/** Hidden/offscreen native acceptance. Temporary account, synthetic knowledge, loopback model only. */
import { app, ipcMain, dialog, type BrowserWindow } from 'electron'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { BackendCommand } from '../src/shared/contracts/backend'
import { createServer } from 'node:http'
import { createWindow, loadRenderer } from './windows'
import { createLocalRuntime, requireAppFrame } from './local-runtime'
import { registerBusinessIpc } from './business-ipc'
import { createKnowledgeWindow } from './knowledge-window'
import { registerKnowledgeIpc } from './knowledge-ipc'
import { createWorkspaceRuntime } from './workspace-runtime'
import { knowledgeTypingCheck } from './knowledge-typing-check'
import { knowledgeManagedClearCheck } from './knowledge-managed-clear-check'
import { createCollectorMaterials } from './knowledge/collector-materials'

import { executePddPageScript } from './pdd-collection-diagnostics'
import { productCollectionCoverageSchema } from '../src/shared/contracts/platform-product'
import { productKnowledgePackageSchema } from '../src/shared/contracts/product-knowledge'
import type { ProductInputFact } from '../src/shared/contracts/product-knowledge'
import type { ProductLearningEstimate } from '../src/shared/contracts/knowledge-pipeline'
import { productKnowledgeHash } from './knowledge/product-pack'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'knowledge-manager-check-'))
const output = path.resolve('.local/artifacts/knowledge-manager-check/evidence')
fs.mkdirSync(output, { recursive: true })
if (fs.existsSync(path.join(output, 'failure.txt')))
  fs.renameSync(
    path.join(output, 'failure.txt'),
    path.join(output, `previous-failure-${Date.now()}.txt`),
  )
fs.writeFileSync(path.join(output, 'cleanup.json'), JSON.stringify({ directory: root }))
app.setPath('userData', path.join(root, 'electron'))
// 隔离验收由末尾显式 exit 决定结果；清理最后窗口不能抢先把失败变成默认 exit 0。
app.on('window-all-closed', () => {})
let runtime: ReturnType<typeof createWorkspaceRuntime> | undefined,
  parent: BrowserWindow | undefined,
  win: BrowserWindow | undefined
const calls: unknown[] = [],
  checks: string[] = []
const disposals: (() => void)[] = []
const model = createServer(async (req, res) => {
  let text = ''
  for await (const chunk of req) text += chunk
  const payload = JSON.parse(text) as { messages?: { role: string; content: unknown }[] }
  calls.push(payload)
  let content = process.argv.includes('--product-package-only')
    ? '隔离模型：材质为棉。'
    : '隔离模型：依据已审核资料，支持七天退换。'
  // 回环模型只回放协议夹具；它不代表图片语义识别或真实供应商用量。
  if (process.argv.includes('--product-package-only')) {
    const prompt = String(payload.messages?.[0]?.content ?? '')
    if (prompt.includes('电商图片资料读取器'))
      content = JSON.stringify({
        facts: [
          { text: '合成像素观察，仅用于协议验收', kind: 'visible', conditions: [], sequence: null },
        ],
        unknowns: [],
      })
    else if (prompt.includes('商品资料综合整理器')) {
      const input = JSON.parse(
        String(payload.messages?.find((message) => message.role === 'user')?.content),
      ) as {
        scopedInputs: {
          id: string
          inputFacts: Pick<
            ProductInputFact,
            'id' | 'text' | 'protected' | 'steps' | 'conditions' | 'exceptions'
          >[]
        }[]
      }
      content = JSON.stringify({
        title: '隔离验收商品',
        partitions: input.scopedInputs.map((partition) => ({
          id: partition.id,
          sections: [
            {
              id: 'fixture',
              title: '合成资料',
              facts: partition.inputFacts.map((fact, index) => ({
                id: `fixture-${index}`,
                text: fact.text,
                conditions: fact.conditions ?? [],
                exceptions: fact.exceptions ?? [],
                steps: fact.steps ?? [],
                risk: 'normal',
                protected: fact.protected,
              })),
            },
          ],
          coverage: partition.inputFacts.map((fact, index) => ({
            inputFactId: fact.id,
            disposition: 'used',
            factIds: [`fixture-${index}`],
            reason: '',
          })),
        })),
        conflicts: [],
        unknowns: [],
      })
    } else if (prompt.includes('独立商品知识审查员') || prompt.includes('商品知识跨批独立审查员'))
      content = JSON.stringify({
        passed: true,
        issues: [],
        revisitSourceIds: [],
        revisitRegions: [],
      })
  }
  res.setHeader('content-type', 'application/json')
  res.end(
    JSON.stringify({
      choices: [
        {
          finish_reason: 'stop',
          message: {
            content,
          },
        },
      ],
    }),
  )
})
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
async function evaluate<T>(script: string): Promise<T> {
  try {
    return await win!.webContents.executeJavaScript(script, true)
  } catch (cause) {
    throw new Error(`Native evaluation failed: ${script}`, { cause })
  }
}
async function until(script: string) {
  for (let i = 0; i < 150; i++) {
    if (await evaluate<boolean>(script)) return
    await delay(50)
  }
  throw Error('页面等待超时 ' + script + '\n' + (await evaluate<string>('document.body.innerText')))
}
async function click(text: string) {
  await evaluate(
    `(()=>{const node=[...document.querySelectorAll('button,[role="menuitem"]')].find(n=>n.textContent.trim()===${JSON.stringify(text)});if(!node)throw Error('missing button');node.click()})()`,
  )
  await delay(90)
}
/**
 * refresh() replaces the whole panel with the loading placeholder in the misses view, so a
 * filter click must wait for the target button to be mounted and re-enabled. The run() busy
 * gate keeps the filter disabled until the disposition write and its follow-up refresh settle.
 */
async function waitMissFilter(status: 'open' | 'resolved' | 'ignored') {
  await until(`(() => {
    const button=document.querySelector('[data-testid="miss-filter-${status}"]');
    return Boolean(button) && !button.disabled;
  })()`)
}
async function input(selector: string, value: string) {
  await evaluate(
    `(()=>{const n=document.querySelector(${JSON.stringify(selector)});n.value=${JSON.stringify(value)};n.dispatchEvent(new Event('input',{bubbles:true}))})()`,
  )
}
async function screenshot(name: string) {
  await delay(150)
  const image = await win!.webContents.capturePage()
  assert(!image.isEmpty())
  fs.writeFileSync(path.join(output, name), image.toPNG())
}
const deadline = setTimeout(() => {
  console.error('native manager timeout')
  app.exit(1)
}, 120000)
app
  .whenReady()
  .then(async () => {
    await new Promise<void>((resolve) => model.listen(0, '127.0.0.1', resolve))
    const address = model.address()
    assert(address && typeof address !== 'string')
    parent = createWindow({ smoke: true })
    runtime = createWorkspaceRuntime({
      factory: () =>
        createLocalRuntime({ dataDir: path.join(root, 'account'), getWindow: () => parent }),
    })
    disposals.push(registerBusinessIpc(runtime))
    await runtime.start()
    const w = runtime.snapshot().workspaceId
    const command = (
      action: BackendCommand['action'],
      values: Record<string, unknown> = {},
      storeId?: string,
    ) => runtime!.execute({ workspaceId: w, action, values, storeId })
    const a = String(
      (
        await command('add-store', {
          platform: process.argv.includes('--product-package-only') ? 'pdd-web' : 'sim-local',
          storeName: '隔离验收甲店',
        })
      ).data.id,
    )
    const b = String(
      (await command('add-store', { platform: 'sim-local', storeName: '隔离验收乙店' })).data.id,
    )
    await command('select-store', {}, a)
    await command('save-model-settings', {
      baseUrl: `http://127.0.0.1:${address.port}/v1`,
      model: 'local-knowledge-check',
      apiKey: '',
      testConnection: true,
    })
    let repo = runtime.knowledge().repository
    const thumbnail = repo.addAsset(
      fs.readFileSync(path.resolve('src/UI/images/workbench-platform-pdd.png')),
      { name: '现有测试图标.png', mimeType: 'image/png' },
    )
    for (let i = 0; i < 8; i++) {
      const canonical = repo.saveCanonical({
        title: `隔离验收商品 ${i + 1} · 可核对来源及SKU`,
        code: `CHECK-${i + 1}`,
      })
      const binding = repo.bindProduct({
        canonicalId: canonical.id,
        storeId: a,
        productId: `product-${i + 1}`,
        title: canonical.title,
      })
      const source = repo.saveSource({
        kind: 'manual',
        storeId: a,
        bindingId: binding.id,
        label: '合成验收资料',
        text: '这是隔离验收商品资料，仅用于测试。材质为棉，支持七天退换。',
        assetIds: [thumbnail.id],
      })
      const draft = repo.saveDraft({
        scope: { kind: 'canonical', canonicalId: canonical.id },
        question: '支持退换吗',
        answer: '支持七天退换。',
        sourceRefs: [{ sourceId: source.id, revision: source.revision }],
      })
      if (i === 0) {
        repo.bindProduct({ canonicalId: canonical.id, storeId: b, productId: 'other-product' })
        repo.publish({
          entryId: draft.id,
          expectedDraftRevision: draft.revision,
          expectedSourceRevisions: { [source.id]: source.revision },
        })
      }
    }
    createCollectorMaterials(repo).write(a, {
      productId: 'product-1',
      title: '隔离验收商品 1 · 可核对来源及SKU',
      merchantCode: 'CHECK-1',
      description: '合成资料',
      attributes: [],
      images: [],
      skus: [
        {
          skuId: 'red',
          specs: [
            { name: '颜色', value: '红色' },
            { name: '尺码', value: 'L' },
          ],
          merchantCode: 'RED',
          barcode: '',
          price: '19.9',
          stock: 3,
        },
      ],
      sourceUrl: 'https://mms.pinduoduo.com/goods/goods_add/index?goods_id=product-1',
      capturedAt: Date.now() - 7200000,
      detailStatus: 'complete',
      detailNote: '',
    })
    let creations = 0
    const manager = createKnowledgeWindow({
      workspace: () => runtime!.snapshot().workspaceId,
      stores: () => runtime!.snapshot().stores.map((s) => s.id),
      workArea: () => ({ x: 0, y: 0, width: 1440, height: 1000 }),
      create: () => {
        creations++
        win = createWindow({ smoke: true, knowledge: true })
        const native = win
        return {
          isDestroyed: () => native.isDestroyed(),
          setBounds: (bounds) => native.setBounds(bounds),
          show: () => {},
          focus: () => {},
          hide: () => native.hide(),
          destroy: () => native.destroy(),
          on: (_event, listener) => native.on('close', listener),
          webContents: native.webContents,
        }
      },
      load: async () => {
        await loadRenderer(win!, '/knowledge')
      },
    })
    disposals.push(
      registerKnowledgeIpc({
        ipc: {
          handle: (name, handler) => ipcMain.handle(name, handler),
          removeHandler: (name) => ipcMain.removeHandler(name),
        },
        authorize: (event) => requireAppFrame(event as Electron.IpcMainInvokeEvent),
        resolve: () => ({
          workspaceId: runtime!.snapshot().workspaceId,
          request: (request) => runtime!.knowledge().request(request),
        }),
        window: manager,
        restore: (workspaceId, token) => runtime!.restoreKnowledge(workspaceId, token),
        clear: (workspaceId, token, confirmation) =>
          runtime!.clearKnowledge(workspaceId, token, confirmation),
      }),
    )
    await manager.open({ workspaceId: w, storeId: a })
    await until(`document.querySelectorAll('.knowledge-card').length===8`)
    checks.push('real route/preload/trusted IPC/SQLite cards loaded')

    if (process.argv.includes('--product-package-only')) {
      // 此快速草稿由合成来源及程序校验构造，只验原生界面/桥/发布/请求，不冒充真实模型学习效果。
      const binding = repo
        .listBindings()
        .find((item) => item.storeId === a && item.productId === 'product-1' && !item.skuId)!
      const source = repo
        .listSources({ bindingId: binding.id })
        .find((item) => item.label === '合成验收资料')!
      const content = productKnowledgePackageSchema.parse({
        schemaVersion: 1,
        title: binding.title,
        coveredSkuIds: ['red'],
        inputs: [
          {
            id: 'material',
            text: '材质为棉',
            kind: 'static',
            skuIds: [],
            evidence: [
              {
                kind: 'source',
                sourceId: source.id,
                revision: source.revision,
                path: [],
                quote: '材质为棉',
                fingerprint: productKnowledgeHash('材质为棉'),
              },
            ],
            anchors: ['棉'],
          },
        ],
        sections: [
          {
            id: 'material',
            title: '材质',
            facts: [{ id: 'cotton', text: '材质为棉', inputFactIds: ['material'] }],
          },
        ],
        coverage: [{ inputFactId: 'material', disposition: 'used', factIds: ['cotton'] }],
      })
      repo.productPacks.saveDraft({
        bindingId: binding.id,
        expectedRevision: 0,
        inputFingerprint: productKnowledgeHash(content.inputs),
        content,
        validation: {
          strategy: 'quick',
          status: 'passed',
          errors: [],
          independentChecks: 0,
          repairs: 0,
          imageRevisits: 0,
          checkedInputFingerprint: productKnowledgeHash(content.inputs),
          checkedContentHash: productKnowledgeHash(content),
        },
      })
      // 商品卡训练入口只打开预算面板，不能隐式调用模型。
      const beforeOpeningCardTraining = calls.length
      await evaluate('document.querySelector(\'[data-testid="product-knowledge"]\').click()')
      await until('Boolean(document.querySelector(\'[data-testid="knowledge-detail-training"]\'))')
      await evaluate(
        'document.querySelector(\'[data-testid="knowledge-detail-training"]\').click()',
      )
      await until('Boolean(document.querySelector(\'[aria-label="商品综合知识包"]\'))')
      assert.equal(calls.length, beforeOpeningCardTraining, '商品卡训练入口只能导航，不能调用模型')
      const beforeOpeningLearning = calls.length
      await click('原始资料')
      await click('商品综合学习…')
      assert.equal(
        calls.length,
        beforeOpeningLearning,
        '旧商品资料入口只能打开知识包，不能提交重复学习',
      )
      await until(
        "document.querySelector('[data-testid=\"package-preview\"]')?.textContent.includes('材质为棉')",
      )
      await screenshot('product-package-draft.png')
      await click('审核整包…')
      assert.equal(repo.productPacks.getState(binding.id).publishedVersionId, null)
      await click('确认人工审核并发布')
      await until(
        "document.querySelector('[data-testid=\"package-effective\"]')?.textContent.includes('材质为棉')",
      )
      assert(repo.productPacks.getState(binding.id).publishedVersionId)
      const published = repo.productPacks.read(binding.id)
      const compactText = repo.productPacks.project(binding.id).compactText
      await screenshot('product-package-published.png')
      const setupModelRequests = calls.length
      const trialStartedAt = performance.now()
      const cpuBefore = process.cpuUsage()
      await click('试问')
      await input('.knowledge-trial>input', '这款什么材质？')
      await click('试问当前模型')
      await until("document.querySelector('.knowledge-trial')?.textContent.includes('隔离模型')")
      const trialElapsedMs = performance.now() - trialStartedAt
      const cpu = process.cpuUsage(cpuBefore)
      const resources = app
        .getAppMetrics()
        .map((item) => ({ type: item.type, cpu: item.cpu, memory: item.memory }))
      assert.equal(
        calls.length - setupModelRequests,
        1,
        '静态试问只能发一次回环模型请求；连接测试另外统计',
      )
      assert(JSON.stringify(calls.at(-1)).includes('材质为棉'))
      assert(
        !JSON.stringify(calls.at(-1)).includes('支持七天退换'),
        '旧商品问答不能重复注入新包路径',
      )
      repo.saveSource({
        id: source.id,
        expectedRevision: source.revision,
        kind: source.kind,
        storeId: source.storeId,
        bindingId: source.bindingId,
        label: source.label,
        locator: source.locator,
        assetIds: source.assetIds,
        text: source.text.replace('材质为棉', '材质为麻'),
      })
      assert.equal(repo.productPacks.project(binding.id).status, 'blocked')
      await evaluate(
        'document.querySelector(\'[data-testid="knowledge-detail-training"]\').click()',
      )
      await until(
        "document.querySelector('[data-testid=\"package-effective\"]')?.textContent.includes('不会回退旧商品知识')",
      )
      await screenshot('product-package-invalidated.png')
      const trialModelRequests = calls.length - setupModelRequests
      const learningBefore = calls.length
      const learningStartedAt = performance.now()
      const learningCpuBefore = process.cpuUsage()
      const imageUrl = 'https://img.pddpic.com/isolated-protocol.png'
      const learnedRoot = createCollectorMaterials(repo).write(
        a,
        {
          productId: 'learning-wire-product',
          title: '合成学习链路商品',
          merchantCode: '',
          description: '合成静态资料，不代表真实商品',
          attributes: [],
          images: [imageUrl],
          skus: [],
          imageGroups: { carousel: [{ url: imageUrl, position: 1 }], detail: [], sku: [] },
          sourceUrl: 'https://mms.pinduoduo.com/goods/goods_detail?goods_id=learning-wire-product',
          capturedAt: Date.now(),
          detailStatus: 'complete',
          detailNote: '',
        },
        [{ url: imageUrl, assetId: thumbnail.id, mimeType: 'image/png' }],
      ).binding
      const learningEstimate = (await runtime.knowledge().request({
        workspaceId: w,
        operation: 'pipeline',
        input: {
          action: 'product-estimate',
          storeId: a,
          bindingId: learnedRoot.id,
          mode: 'standard',
          force: false,
          unlimitedCalls: true,
          autoRetry: true,
        },
      })) as ProductLearningEstimate
      assert.equal(calls.length, learningBefore, '估算不能调用模型')
      assert.equal(learningEstimate.expectedCalls, 3)
      assert.equal(learningEstimate.unlimitedCalls, true)
      assert.equal(learningEstimate.autoRetry, true)
      assert.equal(typeof learningEstimate.maxCalls, 'number', '不限次数仍保留数字估算')
      const started = (await runtime.knowledge().request({
        workspaceId: w,
        operation: 'pipeline',
        input: {
          action: 'product-start',
          storeId: a,
          bindingId: learnedRoot.id,
          estimateId: learningEstimate.estimateId,
        },
      })) as { jobId: string }
      for (let attempt = 0; attempt < 300; attempt++) {
        const job = repo.getJob(started.jobId)!
        if (['succeeded', 'failed', 'needs-confirmation'].includes(job.status)) break
        await delay(50)
      }
      const learningJob = repo.getJob(started.jobId)!
      assert.equal(learningJob.status, 'succeeded', learningJob.error)
      assert.equal(learningJob.payload.unlimitedCalls, true)
      assert.equal(learningJob.progress.total, null, '无限学习不能显示估算硬上限')
      assert.equal(learningJob.checkpoint.submittedCalls, 3)
      assert.equal(learningJob.checkpoint.totalRetries, 0)
      assert.equal(calls.length - learningBefore, 3, '标准学习应恰有视觉、融合、独立校验三次请求')
      const generatedPackage = repo.productPacks.read(learnedRoot.id)
      assert(generatedPackage.draft)
      assert.equal(generatedPackage.published, null, '模型成功不能自动发布')
      const repeated = (await runtime.knowledge().request({
        workspaceId: w,
        operation: 'pipeline',
        input: {
          action: 'product-estimate',
          storeId: a,
          bindingId: learnedRoot.id,
          mode: 'standard',
          force: false,
          unlimitedCalls: true,
          autoRetry: true,
        },
      })) as ProductLearningEstimate
      assert.equal(repeated.expectedCalls, 0, '同输入应复用三个阶段结果')
      const learningElapsedMs = performance.now() - learningStartedAt
      const learningCpu = process.cpuUsage(learningCpuBefore)
      fs.writeFileSync(
        path.join(output, 'product-package-report.json'),
        JSON.stringify(
          {
            completedAt: new Date().toISOString(),
            fixture: 'synthetic loopback; quick manual publication + standard image/fusion/check',
            checks: [
              'native preload/IPC draft preview',
              'explicit atomic publication',
              'runtime text matches JSON',
              'one static model HTTP request',
              'old product knowledge excluded',
              'source invalidation keeps immutable history',
              'standard image/fusion/independent check: three HTTP requests',
              'unchanged repeat estimate: zero model requests',
            ],
            published,
            compactText,
            modelRequests: calls.length,
            setupModelRequests,
            trialModelRequests,
            learningModelRequests: calls.length - learningBefore,
            learningElapsedMs,
            learningCpu,
            learningResources: app
              .getAppMetrics()
              .map((item) => ({ type: item.type, cpu: item.cpu, memory: item.memory })),
            generatedPackage,
            learningJob,
            repeatedEstimateCalls: repeated.expectedCalls,
            trialElapsedMs,
            timingScope: 'UI触发至回环结果显示，包含轮询；不是远程模型性能',
            cpu,
            resources,
            requests: calls,
            semanticAcceptance: 'not performed; synthetic fixture only',
          },
          null,
          2,
        ),
      )
      manager.dispose()
      return
    }

    if (process.argv.includes('--product-metadata-only')) {
      const fixture = JSON.parse(
        fs.readFileSync(
          path.resolve('tests/fixtures/knowledge-ingestion/pdd-product-metadata.json'),
          'utf8',
        ),
      ) as { expected: import('../src/shared/contracts/platform-product').PlatformProductMetadata }
      const collectionCoverage = productCollectionCoverageSchema.parse(
        Object.fromEntries(
          ['basic', 'attributes', 'description', 'services', 'shipping'].map((name) => [
            name,
            { status: 'captured', source: 'native+page', reason: '' },
          ]),
        ),
      )
      createCollectorMaterials(repo).write(a, {
        ...fixture.expected,
        productId: 'product-1',
        merchantCode: '',
        images: [],
        skus: [],
        capturedAt: Date.now(),
        sourceUrl: 'https://mms.pinduoduo.com/goods/goods_detail?goods_id=product-1',
        detailStatus: 'complete',
        detailNote: '隔离采集夹具',
        collectionCoverage,
      })
      const productBinding = repo
        .listBindings()
        .find(
          (binding) => binding.storeId === a && binding.productId === 'product-1' && !binding.skuId,
        )!
      repo.saveSource({
        kind: 'manual',
        storeId: a,
        bindingId: productBinding.id,
        label: '历史资料验收',
        text: '历史原始正文',
        removed: true,
      })
      const makePoint = (question: string) =>
        repo.saveDraft({
          scope: { kind: 'binding', bindingId: productBinding.id },
          question,
          answer: '隔离验收回答',
        })
      const oldPoint = makePoint('隔离验收：旧撤回知识点')
      repo.withdraw(oldPoint.id, oldPoint.revision)
      const point = makePoint('隔离验收：待删除知识点')
      repo.publish({
        entryId: point.id,
        expectedDraftRevision: point.revision,
        expectedSourceRevisions: {},
      })
      await click('商品 8')
      await evaluate("document.querySelector('[data-testid=product-edit]').click()")
      const deleteButton = '[aria-label="删除知识点：隔离验收：待删除知识点"]'
      await until(`Boolean(document.querySelector(${JSON.stringify(deleteButton)}))`)
      assert(
        !(
          await evaluate<string>("document.querySelector('.product-knowledge-cards').innerText")
        ).includes(oldPoint.question),
      )
      await evaluate(`document.querySelector(${JSON.stringify(deleteButton)}).click()`)
      await until("Boolean(document.querySelector('[aria-label=删除知识点]'))")
      await click('确认删除')
      await until(`!document.querySelector(${JSON.stringify(deleteButton)})`)
      assert.equal(repo.getEntry(point.id), null)
      assert.equal(repo.getBinding(productBinding.id)?.active, true)
      await screenshot('product-knowledge-deleted.png')
      await until(
        "Boolean([...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='原始资料'))",
      )
      await click('原始资料')
      await until("Boolean(document.querySelector('.product-raw-metadata'))")
      const content = await evaluate<string>(
        "document.querySelector('.product-raw-metadata').innerText",
      )
      for (const expected of [
        '商品属性',
        '开锁方式',
        '感应锁、IC卡锁、感应卡、指纹锁、密码锁',
        '服务与承诺',
        '新疆西藏收费默认模板',
        '1件内28.00元，每增加1件，加25.00元',
        '香港、澳门、台湾',
      ])
        assert(content.includes(expected), expected)
      assert(!content.includes('库存'))
      assert.equal(
        await evaluate(
          "[...document.querySelectorAll('.knowledge-sources pre')].every(node => node.closest('details')?.open === false)",
        ),
        true,
        '原料 JSON 应默认折叠',
      )
      assert.equal(
        await evaluate(
          "[...document.querySelectorAll('.knowledge-source-group')].filter(node => node.dataset.sourceGroup !== 'current').every(node => !node.open)",
        ),
        true,
        '其他来源组应默认折叠',
      )
      assert.equal(
        await evaluate("Boolean(document.querySelector('[data-source-group=history]'))"),
        false,
      )
      assert(
        !(
          await evaluate<string>("document.querySelector('.knowledge-sources').textContent")
        ).includes('历史资料验收'),
      )
      assert(
        !(
          await evaluate<string>("document.querySelector('.knowledge-sources').innerText")
        ).includes('版本历史'),
      )
      assert.equal(await evaluate('document.documentElement.scrollWidth>innerWidth'), false)
      assert(
        await evaluate(
          "[...document.querySelectorAll('.knowledge-sources button')].every(button => !button.textContent.includes('导出'))",
        ),
      )
      // 原生离屏绘制避免隐藏窗口截图仍停留在上一帧；不抢用户焦点或遮挡桌面。
      win!.setPosition(-16000, -16000)
      win!.showInactive()
      await delay(350)
      assert(
        await evaluate(
          "(()=>{const r=document.querySelector('.knowledge-workspace').getBoundingClientRect();return r.width>0&&r.height>0&&r.top<innerHeight})()",
        ),
      )
      await screenshot('product-metadata.png')
      await evaluate(
        "[...document.querySelectorAll('.product-raw-metadata h4')].find(n=>n.textContent.includes('配送规则')).scrollIntoView({block:'center'})",
      )
      await screenshot('product-metadata-shipping.png')
      win!.setContentSize(820, 850)
      await until('innerWidth <= 830')
      assert(
        await evaluate(
          `(() => {
            const layout = document.querySelector('.metadata-layout')
            const panel = document.querySelector('.knowledge-sources')
            return getComputedStyle(layout).gridTemplateColumns.trim().split(/\\s+/).length === 1 &&
              panel.scrollWidth <= panel.clientWidth + 1
          })()`,
        ),
        '窄窗口的原始资料应使用单列且没有横向滚动',
      )
      await screenshot('product-metadata-narrow.png')
      fs.writeFileSync(
        path.join(output, 'product-metadata-report.json'),
        JSON.stringify(
          {
            passed: true,
            isolated: true,
            paidModelCalls: 0,
            checks: [
              '真实IPC读取完整商品文字原料',
              '属性与服务承诺分组展示',
              '完整收费原文及地区',
              '不展示库存',
              '其他来源分组折叠，原始 JSON 默认隐藏',
              '仅显示当前商品与其他有效来源，文件留存使用知识库备份',
              '已撤回知识点不显示；确认删除后从数据库和当前商品卡片移除',
              '无页面横向溢出',
              '窄窗口单列且原始资料无横向滚动',
            ],
          },
          null,
          2,
        ),
      )
      manager.dispose()
      return
    }

    if (process.argv.includes('--collection-diagnostics-only')) {
      const job = repo.createJob({ kind: 'collect', storeId: a, payload: {} })
      repo.updateJob(job.id, {
        expectedRevision: job.revision,
        status: 'paused',
        progress: { completed: 0, total: 10 },
        error: '读取详情入口失败：商品原生蓝色标题未唯一核对',
        checkpoint: {
          diagnostics: [
            {
              at: Date.now(),
              step: '打开商品详情',
              status: 'info',
              path: '/goods/goods_list',
              message: '标题没有 href；监听原生蓝色标题点击产生的详情链接',
            },
            {
              at: Date.now(),
              step: '读取详情入口',
              status: 'failed',
              path: '/goods/goods_list',
              message: 'Error: 商品原生蓝色标题未唯一核对',
            },
          ],
        },
      })
      await click('商品 8')
      await until("Boolean(document.querySelector('.collection-diagnostics'))")
      await evaluate("document.querySelector('.collection-diagnostics').open=true")
      assert(
        await evaluate(
          "document.querySelector('.collection-diagnostics').textContent.includes('读取详情入口 · 失败')",
        ),
      )
      assert(
        await evaluate(
          "document.querySelector('.collection-diagnostics').textContent.includes('标题没有 href')",
        ),
      )
      assert.equal(await evaluate('document.documentElement.scrollWidth>innerWidth'), false)
      // 真正的 Electron 页面异常必须能跨进程带回原始原因，而非笼统 Script failed。
      await assert.rejects(
        executePddPageScript(
          win!.webContents,
          '读取详情入口',
          "(()=>{throw Error('商品原生蓝色标题未唯一核对')})()",
        ),
        /读取详情入口失败：Error: 商品原生蓝色标题未唯一核对/,
      )
      await screenshot('collection-diagnostics.png')
      fs.writeFileSync(
        path.join(output, 'collection-diagnostics-report.json'),
        JSON.stringify(
          {
            passed: true,
            isolated: true,
            loopbackModelCalls: calls.length,
            paidModelCalls: 0,
            checks: [
              '任务诊断通过真实 IPC 展示',
              '展开显示步骤和实际错误',
              'Electron 脚本异常保留原始原因',
              '无页面横向溢出',
            ],
          },
          null,
          2,
        ),
      )
      manager.dispose()
      return
    }

    if (process.argv.includes('--batch-learning-only')) {
      const modelCallsBefore = calls.length
      await until(`Boolean(document.querySelector('.knowledge-card > input[type="checkbox"]'))`)
      const emptySelection =
        "(document.querySelector('.knowledge-selection')?.getClientRects().length ?? 0) === 0"
      assert(
        await evaluate(
          `!document.querySelector('[aria-label="返回工作台"], .knowledge-batch-toggle')`,
        ),
      )
      await until(emptySelection)
      await evaluate(`document.querySelector('.knowledge-card > input[type="checkbox"]').click()`)
      await until(
        `document.querySelector('.knowledge-selection')?.innerText.includes('已选 1 项') === true`,
      )
      await click('全选当前筛选 8 项')
      await until(`document.querySelector('.knowledge-selection').innerText.includes('已选 8 项')`)
      await click('学习选中的 8 件商品')
      await until(`document.body.innerText.includes('确认开始学习')`)
      await screenshot('batch-learning-preview.png')
      await click('取消')
      await click('全不选')
      await until(emptySelection)
      await screenshot('batch-learning-toolbar.png')
      assert.equal(calls.length, modelCallsBefore)
      checks.push(
        'selection shows batch actions; select all 8, preview, cancel and clear hide the batch actions; no model call',
      )
      fs.writeFileSync(
        path.join(output, 'batch-learning-report.json'),
        JSON.stringify({ checks, modelRequests: calls.length - modelCallsBefore }, null, 2),
      )
      manager.dispose()
      return
    }

    if (process.argv.includes('--misses-only')) {
      const miss = repo.recordMiss({ storeId: a, question: '隔离验收：售后如何处理？' })
      const ignored = repo.recordMiss({ storeId: a, question: '隔离验收：已忽略的问题' })
      repo.updateMiss(ignored.id, 'ignored')
      repo.recordMiss({ storeId: b, question: '乙店问题不得出现在甲店' })
      await evaluate(
        `(()=>{const n=[...document.querySelectorAll('.knowledge-tools button')].find(n=>n.textContent.includes('问题处理'));n.click()})()`,
      )
      await until(`document.body.innerText.includes('隔离验收：售后如何处理？')`)
      await click('对话质检')
      await until(`Boolean(document.querySelector('.qc-workspace'))`)
      await screenshot('questions-conversation-quality.png')
      await click('待学问题')
      await until(`document.body.innerText.includes('隔离验收：售后如何处理？')`)
      assert(
        !(await evaluate<string>('document.body.innerText')).includes('乙店问题不得出现在甲店'),
      )
      await click('标记解决')
      await until(
        `!document.querySelector('.knowledge-card') && document.body.innerText.includes('已解决')`,
      )
      assert.equal(
        repo.listMisses({ storeId: a }).items.find((item) => item.id === miss.id)?.status,
        'resolved',
      )
      await screenshot('miss-resolved-feedback.png')
      await waitMissFilter('resolved')
      await click('已解决')
      await until(
        `document.querySelector('.knowledge-card')?.textContent.includes('隔离验收：售后如何处理？')`,
      )
      assert((await evaluate<string>('document.body.innerText')).includes('已解决'))
      await screenshot('miss-resolved-history.png')
      await click('重新打开')
      await until(`!document.querySelector('.knowledge-card')`)
      assert.equal(
        repo.listMisses({ storeId: a }).items.find((item) => item.id === miss.id)?.status,
        'open',
      )
      await waitMissFilter('open')
      await click('待处理')
      await until(
        `document.querySelector('.knowledge-card')?.textContent.includes('隔离验收：售后如何处理？')`,
      )
      await click('忽略')
      await until(`!document.querySelector('.knowledge-card')`)
      await waitMissFilter('ignored')
      await click('已忽略')
      await until(`document.querySelectorAll('.knowledge-card').length === 2`)
      await screenshot('miss-ignored-history.png')
      const unanswered = repo.recordMiss({ storeId: a, question: '隔离验收：如何开售后单？' })
      await click('待处理')
      await until(
        `document.querySelector('.knowledge-card')?.textContent.includes('隔离验收：如何开售后单？')`,
      )
      await click('补充答案')
      await until(`Boolean(document.querySelector('[data-testid="draft-answer"]'))`)
      await input('[data-testid="draft-answer"]', '测试答案：在订单详情提交售后申请。')
      await click('保存草稿')
      await until(`document.body.innerText.includes('草稿已自动保存')`)
      const draft = repo.listEntries({ storeId: a, search: unanswered.question }).items[0]
      assert(draft)
      assert.equal(draft.approved, null)
      assert.equal(repo.getMiss(unanswered.id)?.status, 'open')
      await click('审核并发布…')
      await until(`Boolean(document.querySelector('[aria-label="审核发布"]'))`)
      await click('明确审核并发布所选条目')
      for (let i = 0; i < 100 && repo.getMiss(unanswered.id)?.status === 'open'; i++)
        await delay(40)
      assert.equal(repo.getMiss(unanswered.id)?.status, 'resolved')
      assert.equal(repo.getEntry(draft.id)?.status, 'approved')
      checks.push('question tabs share the store, and native draft review resolves its linked gap')
      checks.push(
        'native miss resolution persists through real IPC, gives feedback, removes open record, exposes resolved/ignored history, and reopens without leaking another shop',
      )
      fs.writeFileSync(
        path.join(output, 'misses-report.json'),
        JSON.stringify(
          {
            checkedAt: new Date().toISOString(),
            checks,
            modelRequests: calls.length,
            visibleWindows: false,
          },
          null,
          2,
        ),
      )
      manager.dispose()
      return
    }

    if (process.argv.includes('--inline-progress-only')) {
      const binding = repo
        .listBindings()
        .find((item) => item.storeId === a && item.productId === 'product-1' && !item.skuId)!
      let job = repo.createJob({ kind: 'learn', storeId: a, payload: { bindingIds: [binding.id] } })
      job = repo.updateJob(job.id, {
        expectedRevision: job.revision,
        status: 'running',
        checkpoint: {},
        progress: { completed: 2, total: 8 },
      })
      await click('商品 8')
      await until("document.querySelectorAll('.knowledge-card .progress-spinner').length===1")
      assert.equal(
        await evaluate(
          "[...document.querySelectorAll('nav button')].some(button=>button.textContent.includes('任务'))",
        ),
        false,
      )
      assert.equal(
        await evaluate("document.querySelectorAll('.knowledge-card progress').length"),
        1,
      )
      assert.equal(await evaluate("document.querySelector('.knowledge-card progress').value"), 2)
      assert(
        await evaluate(`(() => {
        const progress = document.querySelector('.knowledge-card-media .knowledge-job-progress');
        const stats = progress?.previousElementSibling;
        if (!progress || !stats) return false;
        const p = progress.getBoundingClientRect(), s = stats.getBoundingClientRect();
        return p.height <= 26 && p.left >= s.right && Math.abs((p.top + p.bottom) / 2 - (s.top + s.bottom) / 2) <= 2;
      })()`),
        'progress stays small on the same row as review counts',
      )
      await screenshot('inline-learning-running.png')
      job = repo.updateJob(job.id, {
        expectedRevision: job.revision,
        status: 'running',
        progress: { completed: 5, total: 8 },
      })
      await until("document.querySelector('.knowledge-card progress')?.value===5")
      assert.equal(await evaluate("document.querySelectorAll('.knowledge-card').length"), 8)
      job = repo.updateJob(job.id, {
        expectedRevision: job.revision,
        status: 'succeeded',
        progress: { completed: 8, total: 8 },
      })
      await until(
        "document.querySelector('.knowledge-card .knowledge-job-progress')?.getAttribute('data-status')==='succeeded'",
      )
      assert.equal(await evaluate("document.querySelectorAll('.progress-spinner').length"), 0)
      assert(
        await evaluate(
          "document.querySelector('.knowledge-job-progress').textContent.includes('待审核')",
        ),
      )
      await screenshot('inline-learning-complete.png')
      repo.updateJob(job.id, {
        expectedRevision: job.revision,
        status: 'failed',
        checkpoint: { state: 'received' },
        error: '合成验收：模型依据不匹配',
        progress: { completed: 5, total: 8 },
      })
      await click('商品 8')
      await until(
        "document.querySelector('.knowledge-card .knowledge-job-progress')?.getAttribute('data-status')==='failed'",
      )
      assert(
        await evaluate(
          "document.querySelector('.knowledge-job-progress').textContent.includes('重试（计费）')",
        ),
      )
      await screenshot('inline-learning-failed.png')
      fs.writeFileSync(
        path.join(output, 'inline-progress-report.json'),
        JSON.stringify(
          {
            passed: true,
            checks: [
              'no task navigation',
              'one product owns progress',
              'running progress polls without navigation',
              'completion prompts review',
              'failure and paid recovery remain inline',
            ],
            isolated: true,
            realModelCalls: 0,
          },
          null,
          2,
        ),
      )
      manager.dispose()
      console.log('Inline product learning native checks passed')
      return
    }

    await click('设置')
    await until(`Boolean(document.querySelector('.knowledge-settings input[type="number"]'))`)
    assert.equal(repo.getSettings().dailyCheckEnabled, false)
    await input('.knowledge-settings input[type="number"][max="10080"]', '90')
    await evaluate(`document.querySelector('.knowledge-settings').requestSubmit()`)
    await until(`document.body.innerText.includes('知识库设置已保存')`)
    assert.equal(repo.getSettings().dynamicTtlMinutes, 90)
    assert.equal(repo.getSettings().dailyCheckEnabled, false)
    await input('.knowledge-settings input[type="number"][max="10080"]', '60')
    await evaluate(`document.querySelector('.knowledge-settings').requestSubmit()`)
    for (let i = 0; i < 100 && repo.getSettings().dynamicTtlMinutes !== 60; i++) await delay(20)
    assert.equal(repo.getSettings().dynamicTtlMinutes, 60)
    checks.push(
      'native reactive settings save crosses preload IPC and persists with daily checking default off',
    )
    await click('商品 8')
    await screenshot('manager-1280.png')
    await manager.open({ workspaceId: w, storeId: b })
    await until(
      `document.querySelector('[data-testid="knowledge-store"]').dataset.storeId===${JSON.stringify(b)}`,
    )
    assert.equal(creations, 1)
    assert.equal(runtime.snapshot().selection.storeId, a)
    checks.push('single manager window carries explicit shop without reception selection mutation')
    await manager.open({ workspaceId: w, storeId: a })
    await until(`document.querySelectorAll('.knowledge-card').length===8`)
    await until(`!document.querySelector('[data-testid="custom-tab"]')`)
    const pendingTab = `[...document.querySelectorAll('.knowledge-tabs button')].find(button=>button.textContent.trim().startsWith('待审核'))`
    const writeOne = `document.querySelector('[data-testid="write-one"]')`
    await evaluate(`${pendingTab}.click()`)
    await until(`${writeOne}&&!${writeOne}.disabled`)
    await evaluate(`${writeOne}.click()`)
    await until(`Boolean(document.querySelector('[data-testid="draft-question"]'))`)
    await input('[data-testid="draft-question"]', '隔离发货问题')
    await input('[data-testid="draft-answer"]', '仅限测试：48小时发货')
    await delay(850)
    const draft = repo.listEntries({ storeId: a, search: '隔离发货问题' }).items[0]
    assert(draft)
    assert.equal(draft.approved, null)
    checks.push('native editing autosaves SQLite draft without publication')
    // A shop-wide answer can be applied explicitly from its editor. Use the pending
    // list to review the autosaved draft through the full confirmation flow.
    await evaluate(`${pendingTab}.click()`)
    const reviewButton = `[...document.querySelectorAll('.knowledge-content .knowledge-card')].find(card=>card.querySelector('b')?.textContent==='隔离发货问题')?.querySelector('.knowledge-card-actions button.primary')`
    // The cards can render before the view-change operation releases its busy guard.
    const pendingReady = `[...document.querySelectorAll('button:enabled')].some(button=>button.textContent.trim()==='全选本页')`
    await until(
      `(${pendingReady})&&Boolean(${reviewButton})&&!document.querySelector('[aria-label="知识编辑与审核"]')`,
    )
    await evaluate(`${reviewButton}.click()`)
    await until(`Boolean(document.querySelector('[aria-label="审核发布"]'))`)
    const reviewText = await evaluate<string>(
      `document.querySelector('[aria-label="审核发布"]').innerText`,
    )
    assert(reviewText.includes('隔离验收甲店') && reviewText.includes('隔离发货问题'))
    assert.equal(repo.getEntry(draft.id)?.approved, null)
    await screenshot('manager-review.png')
    await click('明确审核并发布所选条目')
    await until(`!document.querySelector('[aria-label="审核发布"]')`)
    assert.equal(repo.getEntry(draft.id)?.status, 'approved')
    await evaluate(`document.querySelector('[aria-label="批量审核结果"] footer button').click()`)
    await until(`${writeOne}&&!${writeOne}.disabled`)
    await evaluate(`${writeOne}.click()`)
    await until(`Boolean(document.querySelector('[aria-label="知识编辑与审核"]'))`)
    await click('试问')
    await input('.knowledge-trial>input', '隔离发货问题')
    await click('试问当前模型')
    await until(`document.querySelector('.knowledge-trial')?.textContent.includes('隔离模型')`)
    assert(calls.length >= 2)
    assert.equal(repo.listMisses({}).total, 0)
    checks.push('trial uses existing local model transport and produces zero real misses')
    await command('start-training', { question: '隔离发货问题', history: [] }, a)
    assert(JSON.stringify(calls.at(-1)).includes('reviewed-knowledge'))
    assert(JSON.stringify(calls.at(-1)).includes('48小时发货'))
    checks.push('existing training AiClient serializes reviewed knowledge through same resolver')
    win!.setSize(1366, 768)
    win!.webContents.setZoomFactor(1.5)
    await screenshot('manager-150-percent.png')
    assert(await evaluate<boolean>('document.documentElement.scrollWidth<=window.innerWidth+1'))
    checks.push('1366x768 at 150 percent has no document horizontal overflow')
    await click('保存并关闭')
    await manager.open({ workspaceId: w, storeId: a })
    win!.close()
    await delay(100)
    assert(!win!.isDestroyed())
    checks.push('close request retains native window and persists draft before hide')
    assert(!fs.existsSync(path.join(runtime.dataDirectory(), 'product-knowledge.json')))
    assert(!fs.existsSync(path.join(runtime.dataDirectory(), 'intent-knowledge.json')))
    checks.push('old JSON constructors performed zero writes')
    // Exact trace evidence through actual AiClient serialization, followed by the existing ReviewConsole gate.
    const legacy = await command(
      'save-product',
      {
        productId: 'legacy-test',
        title: '旧兼容测试',
        description: '未经审核不会使用',
        specifications: '',
        price: '',
        enabled: true,
      },
      a,
    )
    const entry = repo.listEntries({ storeId: a, search: '旧兼容测试' }).items[0]
    assert(entry)
    assert.equal((legacy.data as { enabled: boolean }).enabled, false)
    const knowledge = await runtime.knowledge().context({
      thread: [{ from: 'buyer', content: '隔离发货问题' }],
      reviewContext: { storeId: a, uid: 'real-check', purpose: 'reply' },
    })
    runtime.knowledge().captureTrace('exact-native-trace', knowledge)
    assert(runtime.knowledge().citationsCurrent('exact-native-trace'))
    repo.withdraw(draft.id, repo.getEntry(draft.id)!.revision)
    assert(!runtime.knowledge().citationsCurrent('exact-native-trace'))
    checks.push('compat save stays draft, exact evidence invalidates on withdrawal')
    // Actual simulator → existing collector/worker → configured loopback AiClient → review console.
    const live = repo.saveDraft({
      scope: { kind: 'store', storeId: a },
      question: '模拟验收售后',
      answer: '模拟验收售后可七天退换',
    })
    repo.publish({
      entryId: live.id,
      expectedDraftRevision: live.revision,
      expectedSourceRevisions: {},
    })
    assert((await runtime.openSimulatorPage()).ok)
    const base = new URL(runtime.simulatorStatus().url)
    const sim = async (route: string, body?: Record<string, string>) => {
      const url = new URL(route, base)
      url.searchParams.set('token', base.searchParams.get('token')!)
      url.searchParams.set('storeId', a)
      const response = await fetch(
        url,
        body
          ? {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(body),
            }
          : {},
      )
      assert(response.ok)
      return response.json()
    }
    const state = (await sim('/api/state')) as { personas: { uid: string }[] },
      uid = state.personas[0]!.uid
    await command('set-ai', { enabled: true }, a)
    await sim('/api/send', { storeId: a, uid, text: '模拟验收售后' })
    for (
      let i = 0;
      i < 200 &&
      !runtime.snapshot().review.replies.some((r) => r.uid === uid && r.status === 'pending');
      i++
    )
      await delay(100)
    const pending = runtime
      .snapshot()
      .review.replies.find((r) => r.uid === uid && r.status === 'pending')
    assert(pending, JSON.stringify(runtime.snapshot().review))
    assert(JSON.stringify(calls.at(-1)).includes('模拟验收售后可七天退换'))
    repo.withdraw(live.id, repo.getEntry(live.id)!.revision)
    await assert.rejects(
      command('review-reply', { id: pending.id, approve: true }),
      /知识|失效|变化|过期/,
    )
    const thread = (await sim(`/api/thread?uid=${encodeURIComponent(uid)}`)) as {
      messages: { from: string }[]
    }
    assert.equal(thread.messages.filter((m) => m.from === 'seller').length, 0)
    await command('set-ai', { enabled: false }, a)
    checks.push(
      'actual simulator worker/model/review pipeline retrieves approved knowledge; withdrawal blocks approval and produces zero simulated sends',
    )
    await knowledgeTypingCheck(path.join(root, 'typing'))
    checks.push(
      'real offline PDD DOM adapter: expiry/withdraw/source/override invalidate during typing and immediately before click; eight cases zero clicks',
    )
    await click('关闭')
    // One thousand products, SQL page bounds and renderer lazy thumbnails.
    const started = performance.now()
    repo.transaction(() => {
      for (let i = 8; i < 1000; i++) {
        const c = repo.saveCanonical({ title: `容量商品${i + 1}` })
        repo.bindProduct({ canonicalId: c.id, storeId: a, productId: `capacity-${i + 1}` })
      }
    })
    const pagingStarted = performance.now(),
      page = repo.listProducts({ storeId: a, offset: 980, limit: 20 })
    assert.equal(page.total, 1001)
    assert.equal(page.items.length, 20)
    const pageMs = performance.now() - pagingStarted
    assert(pageMs < 2000)
    win!.webContents.setZoomFactor(1)
    await manager.open({ workspaceId: w, storeId: a })
    await until(`document.querySelectorAll('.knowledge-content > .knowledge-card').length===20`)
    assert(
      await evaluate<boolean>(
        `document.querySelectorAll('.knowledge-content > .knowledge-card img').length<=20`,
      ),
    )
    for (const [width, height, zoom, name] of [
      [1366, 768, 1, 'final-1366'],
      [1920, 1080, 1, 'final-1920'],
      [1350, 1050, 1.5, 'final-900-logical'],
      [1366, 768, 1.5, 'final-1366-150'],
    ] as const) {
      win!.setSize(width, height)
      win!.webContents.setZoomFactor(zoom)
      await screenshot(`${name}.png`)
      assert(await evaluate<boolean>('document.documentElement.scrollWidth<=window.innerWidth+1'))
    }
    checks.push(
      `1001 products (including legacy fixture), bounded20 cards/lazy images; page980=${Math.round(pageMs)}ms; seed=${Math.round(performance.now() - started)}ms; 1366/1920/900logical/150% native captures`,
    )
    win!.webContents.setZoomFactor(1)
    const family = repo.listProducts({ storeId: a, limit: 1 }).items[0]!.canonical
    const backup = repo.createBackup(path.join(root, 'restore-backup'), { canonicalId: family.id })
    repo.saveCanonical({
      id: family.id,
      expectedRevision: family.revision,
      title: '临时修改待恢复',
    })
    const originalPicker = dialog.showOpenDialog
    dialog.showOpenDialog = (async () => ({
      canceled: false,
      filePaths: [path.join(backup.directory, 'manifest.json')],
    })) as typeof dialog.showOpenDialog
    try {
      // Full restoration moved from the toolbar menu to Settings → advanced. Expand it
      // explicitly so this native check still exercises the original full/family archive.
      await click('设置')
      await until(`!!document.querySelector('.knowledge-advanced-settings')`)
      await evaluate(
        `(()=>{const details=document.querySelector('.knowledge-advanced-settings');if(!details.open)details.querySelector('summary').click()})()`,
      )
      await until(`document.querySelector('.knowledge-advanced-settings').open`)
      await click('恢复旧全库备份')
      await until(`document.body.innerText.includes('确认恢复范围')`)
      await screenshot('final-restore-preview.png')
      await click('停止服务并恢复上述范围')
      await until(`document.body.innerText.includes('知识库已恢复')`)
      repo = runtime.knowledge().repository
      assert.equal(repo.getCanonical(family.id)?.title, family.title)
      assert.notEqual(runtime.snapshot().workspaceId, w)
      assert(runtime.snapshot().stores.every((s) => s.aiEnabled === false))
      assert.equal(repo.listProducts({ storeId: a }).total, 1001)
      checks.push(
        'settings-advanced native picker/opaque preview/IPC owner closes writer and restores family, new manager context survives; unrelated1000 retained and AI startup defaults respected',
      )
    } finally {
      dialog.showOpenDialog = originalPicker
    }
    const bBefore = repo.listProducts({ storeId: b }).total
    const beforeClearWorkspace = runtime.snapshot().workspaceId
    await click('设置')
    await until(`!!document.querySelector('.knowledge-clear-settings select')`)
    assert.equal(
      await evaluate<string>(`document.querySelector('.knowledge-clear-settings select').value`),
      'store',
    )
    await screenshot('final-clear-settings.png')
    await click('预览清除范围')
    await until(`!!document.querySelector('[aria-label="确认清除知识库"]')`)
    assert(
      await evaluate<boolean>(
        `[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='备份并清除').disabled`,
      ),
    )
    await input('[aria-label="清除确认文字"]', '清除当前店铺')
    await screenshot('final-clear-preview.png')
    await click('备份并清除')
    await until(`document.body.innerText.includes('知识库已清除')`)
    repo = runtime.knowledge().repository
    assert.notEqual(runtime.snapshot().workspaceId, beforeClearWorkspace)
    assert.equal(repo.listProducts({ storeId: a }).total, 0)
    await until(`!!document.querySelector('[data-testid="knowledge-first-import"]')`)
    assert(
      !(await evaluate<boolean>(
        `document.body.innerText.includes('账号工作区已改变，请从目标店铺重新打开知识库')`,
      )),
    )
    await screenshot('final-first-import-after-clear.png')
    const jobsBeforeRead = repo.rows('jobs').length
    await click('从店铺后台读取')
    await until(`!!document.querySelector('[role="alert"]')`)
    assert.equal(repo.rows('jobs').length, jobsBeforeRead)
    assert(
      await evaluate<boolean>(`!!document.querySelector('[data-testid="knowledge-first-import"]')`),
    )
    assert(await evaluate<boolean>('document.documentElement.scrollWidth<=window.innerWidth+1'))
    checks.push(
      'empty shop after clear returns to first-import panel; backend-read action reaches real capability checks, reports unsupported fixture honestly and creates no collection or learning job',
    )
    assert.equal(repo.listProducts({ storeId: b }).total, bBefore)
    const recoveryPath = repo.getLastBackupDirectory()
    assert(recoveryPath && fs.existsSync(path.join(recoveryPath, 'manifest.json')))
    assert(
      runtime.snapshot().stores.length === 2 &&
        runtime.snapshot().stores.every((s) => !s.aiEnabled),
    )
    checks.push(
      'native Settings defaults to current shop; typed confirmation/full auto backup/owner IPC rebuild clears A and preserves B, store registry and AI startup off',
    )
    await click('设置')
    await until(`!!document.querySelector('.knowledge-clear-settings select')`)
    await evaluate(
      `(()=>{const n=document.querySelector('.knowledge-clear-settings select');n.value='account';n.dispatchEvent(new Event('change',{bubbles:true}))})()`,
    )
    await click('预览清除范围')
    await until(
      `document.body.innerText.includes('当前账号的全部店铺知识库') && !!document.querySelector('[aria-label="清除确认文字"]')`,
    )
    await input('[aria-label="清除确认文字"]', '清空当前账号')
    await click('备份并清除')
    await until(
      `document.body.innerText.includes('知识库已清除') && !document.querySelector('[aria-label="确认清除知识库"]')`,
    )
    repo = runtime.knowledge().repository
    assert.equal(repo.rows('entries').length, 0)
    assert.equal(repo.rows('bindings').length, 0)
    assert.equal(runtime.snapshot().stores.length, 2)
    assert.equal(repo.getSettings().dynamicTtlMinutes, 60)
    checks.push(
      'native account-wide clear passes real preload/IPC and empties knowledge while preserving settings and both shops',
    )
    await delay(250)
    manager.dispose()
    await knowledgeManagedClearCheck(root, parent!)
    checks.push(
      'managed encrypted-session fixture: current-shop and account clear initialize authentication first, retain logged-in account/store/configuration, rebuild successfully and leave AI off',
    )
    fs.writeFileSync(
      path.join(output, 'report.json'),
      JSON.stringify(
        {
          completedAt: new Date().toISOString(),
          checks,
          modelRequests: calls.length,
          visibleWindows: false,
        },
        null,
        2,
      ),
    )
    console.log(JSON.stringify({ checks, output }, null, 2))
  })
  .then(async () => {
    // 先终止界面轮询，再拆IPC；避免验收已完成后轮询命中已移除的handler。
    if (win && !win.isDestroyed()) win.destroy()
    if (parent && !parent.isDestroyed()) parent.destroy()
    await delay(50)
    for (const dispose of disposals.reverse()) dispose()
    await runtime?.dispose()
    model.close()
    clearTimeout(deadline)
    app.exit(0)
  })
  .catch(async (error) => {
    console.error(error)
    fs.writeFileSync(
      path.join(output, 'failure.txt'),
      error instanceof Error ? `${error.stack}\nCause: ${String(error.cause)}` : String(error),
    )
    if (win && !win.isDestroyed()) win.destroy()
    if (parent && !parent.isDestroyed()) parent.destroy()
    await delay(50)
    for (const dispose of disposals.reverse()) dispose()
    await runtime?.dispose().catch(() => {})
    model.close()
    clearTimeout(deadline)
    app.exit(1)
  })
