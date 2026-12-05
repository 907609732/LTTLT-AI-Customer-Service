import { hasNativeFrame } from './windows'
import { execFile } from 'node:child_process'
import { BrowserWindow, safeStorage } from 'electron'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { estimateContextTokens, modelMessagesSchema } from './context-compression'
import { defaultReplyPacing, SHOP_RECEPTION_KEYWORDS_SCREEN } from '../src/shared/contracts/backend'
import type { BackendSnapshot, BackendResult, CommandInput } from '../src/shared/contracts/backend'
import type { KnowledgeBridge, KnowledgeDetail } from '../src/shared/contracts/knowledge-client'
import type { KnowledgePage, KnowledgeProductCard } from '../src/shared/contracts/knowledge'

type Check = (name: string, route: string, run: () => Promise<void>) => Promise<void>
/** 全部使用临时工作区、合成文字和本机 HTTP，不打开真实店铺或调用真实模型。 */
export async function businessChecks(options: {
  win: BrowserWindow
  dataDir: string
  check: Check
  load: (route: string) => Promise<void>
  restart: () => Promise<void>
  knowledge: KnowledgeBridge['request']
}) {
  const { win, dataDir, check, load, restart } = options
  const snapshot = () =>
    win.webContents.executeJavaScript(
      'window.yunduoDesktop.backendSnapshot()',
    ) as Promise<BackendSnapshot>
  const execute = async (command: CommandInput): Promise<BackendResult> => {
    const current = await snapshot()
    return win.webContents.executeJavaScript(
      `window.yunduoDesktop.backendExecute(${JSON.stringify({ ...command, values: command.values ?? {}, workspaceId: current.workspaceId })})`,
    )
  }
  const wait = async (expression: string, target = win) => {
    for (let attempt = 0; attempt < 80; attempt++) {
      if (await target.webContents.executeJavaScript(expression)) return
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    throw new Error('等待界面状态超时：' + expression)
  }
  async function selectSetupStep(label: string) {
    const controls = await win.webContents.executeJavaScript(`(() => {
      const steps = [...document.querySelectorAll('.wizard-step')]
      const current = steps.findIndex(step => step.getAttribute('aria-current') === 'step')
      const target = steps.findIndex(step => step.lastElementChild.textContent.trim() === ${JSON.stringify(label)})
      return { current, target, clickable: steps[target]?.matches('button:enabled') === true }
    })()`)
    assert.ok(controls.target >= 0 && controls.current >= 0, '缺少当前步骤或目标步骤')
    if (controls.clickable) {
      const button = `document.querySelectorAll('button.wizard-step')[${controls.target}]`
      await wait(`Boolean(${button} && !${button}.disabled)`)
      await win.webContents.executeJavaScript(`${button}.click()`)
      return
    }
    for (let index = controls.current; index !== controls.target; ) {
      const forward = index < controls.target
      const selector = forward
        ? index === 2
          ? '[data-start]'
          : index === 6
            ? '[data-save]'
            : '[data-next]'
        : index === 7
          ? '.finish-actions button:first-child'
          : '[data-back]'
      const button = `document.querySelector(${JSON.stringify(selector)})`
      await wait(`Boolean(${button} && !${button}.disabled)`)
      await win.webContents.executeJavaScript(`${button}.click()`)
      index += forward ? 1 : -1
      await wait(
        `document.querySelectorAll('.wizard-step')[${index}]?.getAttribute('aria-current') === 'step'`,
      )
    }
  }
  const clickText = (selector: string, text: string) =>
    win.webContents.executeJavaScript(
      `(() => {const node=Array.from(document.querySelectorAll(${JSON.stringify(selector)})).find(el=>el.textContent.trim()===${JSON.stringify(text)}); if(!node) throw Error('缺少可点击项：'+${JSON.stringify(text)}); node.click()})()`,
    )
  const chooseSelect = async (label: string, option: string) => {
    await win.webContents.executeJavaScript(
      `(() => {const field=document.querySelector(${JSON.stringify(`[aria-label="${label}"]`)}); const root=field?.closest('.el-select'); if(!root) throw Error('缺少下拉框：'+${JSON.stringify(label)}); root.querySelector('.el-select__wrapper').click()})()`,
    )
    await wait(
      `Array.from(document.querySelectorAll('.el-select-dropdown__item')).some(node => node.textContent.trim()===${JSON.stringify(option)})`,
    )
    await clickText('.el-select-dropdown__item', option)
  }
  const chooseRadio = (label: string, text: string) =>
    win.webContents.executeJavaScript(
      `(() => {const group=document.querySelector(${JSON.stringify(`[aria-label="${label}"]`)}); if(!group) throw Error('缺少选项组：'+${JSON.stringify(label)}); const node=Array.from(group.querySelectorAll('.el-radio')).find(el=>el.textContent.trim()===${JSON.stringify(text)}); if(!node) throw Error('缺少选项：'+${JSON.stringify(text)}); node.click()})()`,
    )
  // These offline policy fixtures resume at configuration, without opening a real merchant session.
  async function seedSettingsProgress(id: string) {
    const key = 'shop-onboarding-progress:v2:' + JSON.stringify(id)
    await win.webContents.executeJavaScript(
      `localStorage.setItem(${JSON.stringify(key)}, JSON.stringify({ phase: 'settings', position: 0 }))`,
    )
  }
  const setInput = (label: string, value: string) =>
    win.webContents.executeJavaScript(
      `(() => {const input = document.querySelector(${JSON.stringify(`input[aria-label="${label}"]`)}) || document.querySelector(${JSON.stringify(`textarea[aria-label="${label}"]`)}); if(!input) throw Error('input missing'); input.value=${JSON.stringify(value)}; input.dispatchEvent(new Event('input',{bubbles:true}));})()`,
    )
  let storeA = '',
    storeB = '',
    oldWorkspace = '',
    productId = ''
  const calls: Record<string, unknown>[] = []
  const primaryAuth: string[] = []
  const server = createServer(async (request, response) => {
    let body = ''
    for await (const chunk of request) {
      body += chunk
      if (body.length > 150000) {
        response.writeHead(413)
        response.end()
        return
      }
    }
    const parsedBody = JSON.parse(body) as Record<string, unknown>
    primaryAuth.push(String(request.headers.authorization || ''))
    calls.push(parsedBody)
    const serialized = JSON.stringify(parsedBody.messages)
    const content = serialized.includes('[上下文压缩]')
      ? '历史记录摘要：买家咨询商品，尚未新增任何售后承诺。'
      : serialized.includes('身高170cm，体重60kg，推荐什么尺码')
        ? JSON.stringify({ reply: 'XL 最合适', sizeLabel: 'XL' })
        : JSON.stringify({ reply: '本机模型夹具回复' })
    response.setHeader('content-type', 'application/json')
    response.end(JSON.stringify({ choices: [{ message: { content } }] }))
  })
  try {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    assert.ok(address && typeof address !== 'string')
    const baseUrl = `http://127.0.0.1:${address.port}/v1`
    await check('business:runtime-log-controls', '/logs', async () => {
      await load('/')
      await execute({ action: 'open-runtime-logs' })
      const popup = BrowserWindow.getAllWindows().find((candidate) =>
        candidate.webContents.getURL().endsWith('#/logs'),
      )
      assert.ok(popup && hasNativeFrame(popup), '日志窗口应使用系统标题栏')
      const waitForLog = (expression: string) => wait(expression, popup)
      const evaluate = (script: string) => popup.webContents.executeJavaScript(script)
      const originalPinned = popup.isAlwaysOnTop()
      assert.equal(originalPinned, false, '接待日志默认不置顶')
      await waitForLog("Boolean(document.querySelector('.logs-header'))")
      await waitForLog(
        "[...document.querySelectorAll('.logs-header button')].some(b => !b.disabled && (b.textContent.trim() === '置顶' || b.textContent.trim() === '取消置顶'))",
      )
      const clickPin = () =>
        evaluate(
          "[...document.querySelectorAll('.logs-header button')].find(b=>b.textContent.trim()==='置顶'||b.textContent.trim()==='取消置顶').click()",
        )
      try {
        await clickPin()
        for (let i = 0; i < 50 && popup.isAlwaysOnTop() === originalPinned; i++)
          await new Promise((r) => setTimeout(r, 20))
        assert.equal(popup.isAlwaysOnTop(), !originalPinned)
        await waitForLog(
          `document.querySelector('.logs-header [aria-pressed]').getAttribute('aria-pressed')===${JSON.stringify(String(!originalPinned))}`,
        )
        await clickPin()
        for (let i = 0; i < 50 && popup.isAlwaysOnTop() !== originalPinned; i++)
          await new Promise((r) => setTimeout(r, 20))
        assert.equal(popup.isAlwaysOnTop(), originalPinned)
        await waitForLog(
          "![...document.querySelectorAll('.logs-header button')].find(b=>b.textContent.trim()==='清除日志').disabled",
        )
        await evaluate(
          "[...document.querySelectorAll('.logs-header button')].find(b=>b.textContent.trim()==='清除日志').click()",
        )
        await waitForLog("document.body.innerText.includes('已清除')")
        assert.equal((await snapshot()).review.logs.length, 0)
        if (process.platform === 'win32' && process.env.LINGTU_NATIVE_LOG_DRAG === '1') {
          if (popup.isMaximized()) popup.unmaximize()
          popup.setBounds({ x: 80, y: 80, width: 1200, height: 800 })
          popup.setAlwaysOnTop(true)
          popup.show()
          popup.focus()
          await new Promise((r) => setTimeout(r, 500))
          const before = popup.getPosition()
          const handle = popup.getNativeWindowHandle().readUInt32LE(0).toString()
          await new Promise<void>((resolve, reject) =>
            execFile(
              'python',
              [
                '-c',
                'from pywinauto import Desktop; import sys,win32gui; w=Desktop(backend="win32").window(handle=int(sys.argv[1])).wrapper_object(); w.set_focus(); win32gui.SetWindowPos(w.handle,-1,0,0,0,0,0x43); w.drag_mouse_input(src=(250,12),dst=(330,72),absolute=False)',
                handle,
              ],
              { timeout: 20000, windowsHide: true },
              (error) => (error ? reject(error) : resolve()),
            ),
          )
          const after = popup.getPosition()
          assert(
            Math.abs(after[0] - before[0]) >= 40 && Math.abs(after[1] - before[1]) >= 30,
            `native titlebar drag did not move the actual window: ${before} -> ${after}`,
          )
        }
        fs.mkdirSync(path.resolve('.local/artifacts/runtime-log-controls'), { recursive: true })
        fs.writeFileSync(
          path.resolve('.local/artifacts/runtime-log-controls/native.png'),
          (await popup.webContents.capturePage()).toPNG(),
        )
      } finally {
        popup.destroy()
      }
    })
    await check('business:ui-add-store', '/', async () => {
      await load('/')
      // 默认只展示真实平台，模拟店铺和可选名称位于按需展开的更多选项。
      await win.webContents.executeJavaScript(
        `document.querySelector('[aria-label="添加店铺"]').click()`,
      )
      await wait(`Boolean(document.querySelector('.add-platform-dialog [data-platform]'))`)
      const dialog = (await win.webContents.executeJavaScript(`(() => {
        const dialog = document.querySelector('.add-platform-dialog');
        return {
          platforms: Array.from(dialog.querySelectorAll('[data-platform]')).map((node) => node.getAttribute('data-platform')),
          nameInput: Boolean(dialog.querySelector('input[aria-label="店铺名称"]')),
          simulatedEntry: Boolean(document.querySelector('[aria-label="本机模拟店铺入口"]')),
          submitDisabled: dialog.querySelector('button[type="submit"]').disabled,
        };
      })()`)) as {
        platforms: (string | null)[]
        nameInput: boolean
        simulatedEntry: boolean
        submitDisabled: boolean
      }
      assert.deepEqual(dialog.platforms, [
        'pdd-web',
        'doudian-web',
        'jd',
        'qianfan',
        'dewu',
        'kuaishou',
        'wechat',
        'qianniu',
        'xianyu',
      ])
      assert.equal(dialog.platforms.includes('sim-local'), false, '模拟店铺不列入真实平台')
      assert.equal(dialog.simulatedEntry, false, '未展开更多选项时不显示模拟入口')
      assert.equal(dialog.nameInput, false, '默认无需输入店名')
      assert.equal(dialog.submitDisabled, true, '未选平台不能提交')
      await win.webContents.executeJavaScript(
        `document.querySelector('[aria-label="取消添加店铺"]').click()`,
      )
      await wait(
        `!Array.from(document.querySelectorAll('.add-platform-dialog')).some(el => el.getBoundingClientRect().width && el.getBoundingClientRect().height)`,
      )
      // 业务用例需要两个互不串店的合成店铺记录，
      // 因此只经仅测试的 runtime 命令建立离线记录，不打开平台也不访问平台登录页。
      const s = await snapshot()
      oldWorkspace = s.workspaceId
      storeA = String(
        (
          await execute({
            action: 'add-store',
            values: { platform: 'pdd-web', storeName: '隔离测试甲店' },
          })
        ).data.id,
      )
      storeB = String(
        (
          await execute({
            action: 'add-store',
            values: { platform: 'pdd-web', storeName: '隔离测试乙店' },
          })
        ).data.id,
      )
      const created = await snapshot()
      assert.equal(created.stores.length, 2, '双店夹具应只包含两个合成店铺')
      assert.ok(
        created.stores.every((store) => store.platform === 'pdd-web' && !store.aiEnabled),
        '合成店铺只建离线记录且不自动开启 AI',
      )
      await load('/shop/manage?panel=shops')
      await wait(`document.querySelectorAll('.shop-card[data-store]').length === 2`)
      const cards = (await win.webContents.executeJavaScript(
        `Array.from(document.querySelectorAll('.shop-card[data-store]')).map((card) => ({ id: card.getAttribute('data-store'), text: card.textContent }))`,
      )) as { id: string | null; text: string }[]
      assert.deepEqual(
        cards.map((card) => card.id).sort(),
        [storeA, storeB].sort(),
        '店铺列表应显示两个合成店铺',
      )
      assert.ok(cards.some((card) => card.text.includes('隔离测试甲店')))
      assert.ok(cards.some((card) => card.text.includes('隔离测试乙店')))
    })
    await check('business:ui-product-save', '/shop/manage', async () => {
      assert.ok(storeA)
      await execute({ action: 'select-store', storeId: storeA })
      await load('/shop/manage?panel=goods')
      await wait(
        `Array.from(document.querySelectorAll('button')).some(b=>b.textContent.trim()==='新增商品知识'&&!b.disabled)`,
      )
      await win.webContents.executeJavaScript(
        `Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()==='新增商品知识').click()`,
      )
      await wait(`Boolean(document.querySelector('input[aria-label="商品名称"]'))`)
      await setInput('商品编号', 'fixture-sku')
      await setInput('商品名称', '隔离测试门锁')
      await setInput('商品说明', '仅甲店知识 NFC 识别资料')
      await win.webContents.executeJavaScript(
        `document.querySelector('.el-dialog form button[type="submit"]').click()`,
      )
      await wait(
        `document.body.innerText.includes('隔离测试门锁') && document.querySelectorAll('.el-overlay:not([style*="display: none"])').length === 0`,
      )
      const result = await execute({
        action: 'list-products',
        storeId: storeA,
        values: { offset: 0, limit: 20 },
      })
      const items = result.data.items as { id: string; version: number }[]
      assert.equal(items.length, 1)
      productId = items[0].id
      assert.equal((await execute({ action: 'list-products', storeId: storeB })).data.total, 0)
      await assert.rejects(
        execute({
          action: 'remove-product',
          storeId: storeB,
          values: { id: productId, version: items[0].version, confirmed: true },
        }),
      )
    })
    await check('business:csv-preview-and-conflict', '/shop/manage', async () => {
      const csv = 'productId,title,description\nfixture-csv,CSV测试,仅用于隔离测试'
      const preview = await execute({
        action: 'preview-product-import',
        storeId: storeA,
        values: { csv },
      })
      assert.equal((await execute({ action: 'list-products', storeId: storeA })).data.total, 1)
      await execute({
        action: 'import-products',
        storeId: storeA,
        values: { csv, revision: preview.data.revision, mode: 'skip', confirmed: true },
      })
      await assert.rejects(
        execute({
          action: 'import-products',
          storeId: storeA,
          values: { csv, revision: preview.data.revision, mode: 'replace', confirmed: true },
        }),
      )
      assert.equal((await execute({ action: 'list-products', storeId: storeA })).data.total, 2)
    })
    await check('business:model-settings-and-training', '/settings', async () => {
      // 自定义本机HTTP夹具直接走正式配置命令；生产登录入口仅提供厂商预设。
      await execute({
        action: 'save-model-settings',
        values: {
          baseUrl,
          model: 'fixture-custom-multimodal',
          apiKey: safeStorage.isEncryptionAvailable() ? 'fixture-only-not-a-provider-key' : '',
          testConnection: true,
        },
      })
      assert.ok(calls.length >= 1)
      const s = await snapshot()
      assert.equal(s.config.ai.baseUrl, baseUrl)
      assert.equal(s.capabilities.vision.supported, true)
      assert.equal(s.capabilities.vision.model, 'fixture-custom-multimodal')
      assert.equal(s.capabilities.modelMode, 'local')
      assert.ok(!JSON.stringify(s).includes('fixture-only-not-a-provider-key'))
      if (safeStorage.isEncryptionAvailable())
        assert.ok(
          !fs
            .readFileSync(path.join(dataDir, 'secrets.json'), 'utf8')
            .includes('fixture-only-not-a-provider-key'),
        )
      // A legacy save is a draft. Exercise explicit review before expecting it in real model context.
      const products = (await options.knowledge({
        workspaceId: s.workspaceId,
        operation: 'query',
        query: { type: 'products', page: { storeId: storeA } },
      })) as KnowledgePage<KnowledgeProductCard>
      const product = products.items.find((item) => item.binding.productId === 'fixture-sku')
      assert.ok(product)
      const detail = (await options.knowledge({
        workspaceId: s.workspaceId,
        operation: 'query',
        query: { type: 'detail', canonicalId: product.canonical.id, storeId: storeA },
      })) as KnowledgeDetail
      const draft = detail.entries.find((entry) => entry.draft.answer.includes('仅甲店知识'))?.draft
      assert.ok(draft)
      const beforeReview = calls.length
      await assert.rejects(
        execute({
          action: 'start-training',
          storeId: storeA,
          values: { question: '门锁支持 NFC 吗', productId: 'fixture-sku', history: [] },
        }),
        /已启用的有效商品/,
      )
      assert.equal(calls.length, beforeReview, '未审核商品不能发起模型调用')
      await options.knowledge({
        workspaceId: s.workspaceId,
        operation: 'command',
        command: {
          type: 'publish',
          review: {
            entryId: draft.id,
            expectedDraftRevision: draft.revision,
            expectedSourceRevisions: Object.fromEntries(
              draft.sourceRefs.map((ref) => [ref.sourceId, ref.revision]),
            ),
          },
        },
      })
      const training = await execute({
        action: 'start-training',
        storeId: storeA,
        values: { question: '门锁支持 NFC 吗', productId: 'fixture-sku', history: [] },
      })
      assert.equal(training.data.reply, '本机模型夹具回复')
      assert.ok(JSON.stringify(calls.at(-1)).includes('仅甲店知识'))
      const debug = (await snapshot()).review.traces.at(-1)
      assert.ok(debug)
      assert.ok(debug.messages.includes('仅甲店知识'))
      assert.ok(debug.messages.includes('最近对话'))
      assert.equal(debug.model, 'fixture-custom-multimodal')
      assert.equal(debug.reply, '本机模型夹具回复')
      assert.ok(typeof debug.durationMs === 'number' && debug.durationMs >= 0)
      assert.equal(typeof debug.startedAt, 'number')
      assert.equal(typeof debug.completedAt, 'number')
      assert.ok(
        !JSON.stringify((await snapshot()).review).includes('fixture-only-not-a-provider-key'),
      )
    })
    await check('business:reply-pacing-settings', '/', async () => {
      // 单独选择本用例时前面的路由检查不会加载文档；先装载应用页面，preload 快照才可用。
      await load('/')
      const initialStores = await snapshot()
      if (!initialStores.stores.length) {
        await execute({
          action: 'add-store',
          values: { platform: 'sim-local', storeName: '间隔验证店' },
        })
      }
      await seedSettingsProgress((await snapshot()).stores[0]!.id)
      await load('/shop/manage?panel=shops')
      await wait(`Boolean(document.querySelector('[data-action="resume-onboarding"]'))`)
      await win.webContents.executeJavaScript(
        `document.querySelector('[data-action="resume-onboarding"]').click()`,
      )
      await wait(`Boolean(document.querySelector('[data-start]:enabled'))`)
      assert.equal(
        await win.webContents.executeJavaScript(`
        (() => {
          const steps = [...document.querySelectorAll('button.wizard-step')]
          return steps[2]?.getAttribute('aria-current') === 'step' &&
            steps.filter(step => step.disabled).map(step => steps.indexOf(step)).join(',') === '0,2,8' &&
            !document.querySelector('.new-store-title button:enabled') &&
            document.querySelector('.intro-art img')?.complete === true
        })()
      `),
        true,
      )
      await wait(
        `Boolean(document.querySelector('.workbench-shell.setup-intro-view')) && Boolean(document.querySelector('.intro-art img')?.naturalWidth)`,
      )
      win.show()
      win.focus()
      await new Promise((resolve) => setTimeout(resolve, 350))
      fs.mkdirSync(path.resolve('.local/artifacts/desktop'), { recursive: true })
      fs.writeFileSync(
        path.resolve('.local/artifacts/desktop/shop-setup-intro.png'),
        (await win.capturePage()).toPNG(),
      )
      await selectSetupStep('客服风格')
      await wait(`Boolean(document.querySelector('.reply-pacing .el-select'))`)
      const footer = await win.webContents.executeJavaScript(
        `document.querySelector('.sidebar-footer').innerText`,
      )
      assert.doesNotMatch(footer, /快捷回复/)
      assert.doesNotMatch(footer, /设置|定时任务/)
      // 桌面检查可能在同一数据目录重复运行，先把节奏显式恢复为默认随机模式。
      const pacingStoreId = (await snapshot()).stores[0]!.id
      const before = (await snapshot()).pacingByStore[pacingStoreId]!
      await execute({
        action: 'save-config',
        screenId: 'REPLY_PACING',
        storeId: pacingStoreId,
        values: {
          ...defaultReplyPacing,
          expected: before,
        },
      })
      const initialPacing = (await snapshot()).pacingByStore[pacingStoreId]!
      assert.deepEqual(initialPacing, defaultReplyPacing)
      assert.match(
        await win.webContents.executeJavaScript(
          `document.querySelector('.reply-pacing .pacing-current').title`,
        ),
        /2～4 秒随机/,
      )
      assert.equal(
        await win.webContents.executeJavaScript(
          `Boolean(document.querySelector('[aria-label="随机间隔下限（秒）"]'))`,
        ),
        false,
      )
      // 旧版固定秒数只保留审计：设置页保存新节奏不得改写它。
      const legacyInterval = (await snapshot()).config.reply.perUidMinIntervalMs
      await execute({
        action: 'save-config',
        screenId: 'REPLY_PACING',
        storeId: pacingStoreId,
        values: {
          mode: 'custom',
          customMinSeconds: 5,
          customMaxSeconds: 9,
          expected: initialPacing,
        },
      })
      await wait(
        `document.querySelector('.reply-pacing .pacing-current').title.includes('5～9 秒随机')`,
      )
      await wait(`Boolean(document.querySelector('[aria-label="随机间隔下限（秒）"]'))`)
      assert.equal((await snapshot()).config.reply.perUidMinIntervalMs, legacyInterval)
      const savedPacing = (await snapshot()).pacingByStore[pacingStoreId]!
      await assert.rejects(
        execute({
          action: 'save-config',
          screenId: 'REPLY_PACING',
          storeId: pacingStoreId,
          values: {
            mode: 'custom',
            customMinSeconds: 9,
            customMaxSeconds: 5,
            expected: savedPacing,
          },
        }),
      )
      await assert.rejects(
        execute({
          action: 'save-config',
          screenId: 'REPLY_PACING',
          storeId: pacingStoreId,
          values: {
            mode: 'custom',
            customMinSeconds: 1,
            customMaxSeconds: 3601,
            expected: savedPacing,
          },
        }),
      )
      fs.mkdirSync(path.resolve('.local/artifacts/desktop'), { recursive: true })
      fs.writeFileSync(
        path.resolve('.local/artifacts/desktop/reply-pacing-settings.png'),
        (await win.webContents.capturePage()).toPNG(),
      )
      await load('/shop/manage?panel=shops')
    })
    await check('business:setup-reception-migration', '/', async () => {
      await load('/')
      const previousStoreId = (await snapshot()).selection.storeId
      const fixture = await execute({
        action: 'add-store',
        values: { platform: 'sim-local', storeName: '接待迁移验证店' },
      })
      const storeId = String(fixture.data.id)
      try {
        await execute({ action: 'select-store', storeId })
        const progressKey = 'shop-onboarding-progress:v2:' + JSON.stringify(storeId)
        await win.webContents.executeJavaScript(
          `localStorage.setItem(${JSON.stringify(progressKey)}, JSON.stringify({phase: 'import', position: 0}))`,
        )
        await load('/shop/manage?panel=shops')
        await wait(`Boolean(document.querySelector('[data-action="resume-onboarding"]'))`)
        await win.webContents.executeJavaScript(
          `document.querySelector(${JSON.stringify(`.shop-card[data-store="${storeId}"] [data-action="resume-onboarding"]`)}).click()`,
        )
        await wait(`Boolean(document.querySelector('.wizard-step[aria-current="step"]'))`)
        const labels = await win.webContents.executeJavaScript(
          `Array.from(document.querySelectorAll('.wizard-step')).map(el => el.innerText)`,
        )
        assert.equal(labels.length, 9)
        assert.match(labels[4], /物流与发货/)
        assert.match(labels[5], /接待设置/)
        const stepLabels = '.new-store-steps button:enabled > span:last-child'
        await wait(
          `document.querySelector('.new-store-steps [aria-current="step"]').lastElementChild.textContent === '读取商品'`,
        )
        const point = (await win.webContents.executeJavaScript(`(() => {
          const button = [...document.querySelectorAll('.new-store-steps button:enabled')].find(item => item.lastElementChild.textContent === '售后政策')
          if (!button) throw Error('读取商品页不能直接点击售后政策')
          const rect = button.lastElementChild.getBoundingClientRect()
          const x = Math.floor(rect.x + rect.width / 2), y = Math.floor(rect.y + rect.height / 2)
          if (!button.contains(document.elementFromPoint(x, y))) throw Error('售后政策点击区域被遮挡')
          return {x, y}
        })()`)) as { x: number; y: number }
        win.webContents.focus()
        win.webContents.sendInputEvent({
          type: 'mouseDown',
          button: 'left',
          clickCount: 1,
          ...point,
        })
        win.webContents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...point })
        await wait(
          `document.querySelector('.new-store-steps [aria-current="step"]').lastElementChild.textContent === '售后政策'`,
        )
        assert.equal(
          await win.webContents.executeJavaScript(
            `[...document.querySelectorAll('.new-store-steps .wizard-step.passed')].map(node => node.lastElementChild.textContent).join(',')`,
          ),
          '登录',
        )
        await clickText(stepLabels, '确认信息')
        await wait(`Boolean(document.querySelector('.finish-actions button:last-child'))`)
        await clickText('.finish-actions button', '确认并保存')
        await wait(
          `document.querySelector('.wizard-error')?.textContent.includes('请至少选择一个发货地')`,
        )
        assert.equal(
          await win.webContents.executeJavaScript(
            `document.querySelector('.new-store-steps [aria-current="step"]').lastElementChild.textContent`,
          ),
          '物流与发货',
        )
        await wait(`Boolean(document.querySelector('[aria-label="发货时效"]'))`)
        for (const label of ['发货地', '常用快递', '支持指定快递', '提供运费险', '其他发货说明'])
          assert.equal(
            await win.webContents.executeJavaScript(
              `Boolean(document.querySelector('[aria-label="${label}"]'))`,
            ),
            true,
          )
        await chooseSelect('发货地', '浙江')
        await chooseSelect('常用快递', '顺丰速运')
        await chooseRadio('支持指定快递', '否')
        await chooseRadio('发货时效', '24小时内')
        await chooseRadio('提供运费险', '否')
        await clickText(stepLabels, '确认信息')
        await clickText('.finish-actions button', '确认并保存')
        await wait(
          `document.querySelector('.new-store-content')?.textContent.includes('请先完成商品读取或导入，再确认保存')`,
        )
        await wait(`Boolean(document.querySelector('.new-store-content [data-onboarding-start]'))`)
        await selectSetupStep('接待设置')
        await wait(`Boolean(document.querySelector('textarea[aria-label="文字欢迎语"]'))`)
        assert.deepEqual(
          await win.webContents.executeJavaScript(
            `Array.from(document.querySelectorAll('.reception-settings > .runtime-page h1'), heading => heading.textContent.trim())`,
          ),
          ['进店欢迎', '转人工设置'],
        )
        assert.equal(
          await win.webContents.executeJavaScript(
            `document.querySelectorAll('.reception-settings .runtime-store-select').length`,
          ),
          0,
        )
        await setInput('文字欢迎语', '隔离接待欢迎语')
        await clickText(stepLabels, '读取商品')
        await wait(`Boolean(document.querySelector('.new-store-content [data-onboarding-start]'))`)
        await clickText(stepLabels, '接待设置')
        await wait(
          `document.querySelector('textarea[aria-label="文字欢迎语"]')?.value === '隔离接待欢迎语'`,
        )
        await win.webContents.executeJavaScript(`document.querySelector('[data-next]').click()`)
        await wait(`Boolean(document.querySelector('[data-save]'))`)
        await win.webContents.executeJavaScript(`document.querySelector('[data-back]').click()`)
        await wait(`Boolean(document.querySelector('textarea[aria-label="文字欢迎语"]'))`)
        assert.equal(
          await win.webContents.executeJavaScript(
            `document.querySelector('textarea[aria-label="文字欢迎语"]').value`,
          ),
          '隔离接待欢迎语',
        )
        await win.webContents.executeJavaScript(
          `document.querySelector('.reception-settings .welcome-text-form').requestSubmit()`,
        )
        await wait(
          `window.yunduoDesktop.backendSnapshot().then(state => state.welcomeByStore[${JSON.stringify(storeId)}]?.text === '隔离接待欢迎语')`,
        )
        assert.equal((await snapshot()).welcomeByStore[storeId]?.text, '隔离接待欢迎语')
        fs.mkdirSync(path.resolve('.local/artifacts/desktop'), { recursive: true })
        fs.writeFileSync(
          path.resolve('.local/artifacts/desktop/setup-reception-migration.png'),
          (await win.webContents.capturePage()).toPNG(),
        )
        await load('/shop/manage?panel=shops')
        await wait(`!document.querySelector('.shop-setup-page')`)
        assert.equal(
          await win.webContents.executeJavaScript(
            `Array.from(document.querySelectorAll('.sider__nav button')).some(el => ['转接人工','进店欢迎'].includes(el.textContent.trim()))`,
          ),
          false,
        )
      } finally {
        // Reception saves increment per-store revisions; isolate those writes
        // from the business fixtures whose original revisions are tested later.
        await execute({ action: 'remove-store', storeId, values: { confirmed: true } })
        const after = await snapshot()
        assert.ok(!after.stores.some((store) => store.id === storeId))
        if (previousStoreId && after.stores.some((store) => store.id === previousStoreId)) {
          await execute({ action: 'select-store', storeId: previousStoreId })
        }
      }
    })
    await check('business:shop-setup-reuse', '/', async () => {
      const log = (step: string) => console.log(`[shop-setup-reuse] ${step}`)
      await load('/')
      const previousStoreId = (await snapshot()).selection.storeId
      const created: string[] = []
      try {
        const source = String(
          (
            await execute({
              action: 'add-store',
              values: { platform: 'pdd-web', storeName: '复用来源测试店' },
            })
          ).data.id,
        )
        const target = String(
          (
            await execute({
              action: 'add-store',
              values: { platform: 'sim-local', storeName: '复用目标测试店' },
            })
          ).data.id,
        )
        created.push(source, target)
        log('stores-created')
        const initial = await snapshot()
        const keywords = {
          keywords: ['来源转接'],
          handoffEnabled: true,
          manualKeywords: ['来源接管'],
          manualEnabled: false,
        }
        const interval = { mode: 'custom', customMinSeconds: 4, customMaxSeconds: 8 }
        await execute({
          action: 'save-config',
          screenId: SHOP_RECEPTION_KEYWORDS_SCREEN,
          storeId: source,
          values: { expected: initial.receptionKeywordsByStore[source], next: keywords },
        })
        await execute({
          action: 'save-config',
          screenId: 'REPLY_PACING',
          storeId: source,
          values: { ...interval, expected: initial.pacingByStore[source] },
        })
        const separate = await snapshot()
        assert.deepEqual(separate.receptionKeywordsByStore[source], keywords)
        assert.deepEqual(separate.pacingByStore[source], interval)
        assert.deepEqual(
          separate.receptionKeywordsByStore[target],
          initial.receptionKeywordsByStore[target],
        )
        assert.deepEqual(separate.pacingByStore[target], initial.pacingByStore[target])
        await execute({
          action: 'save-welcome',
          storeId: target,
          values: { text: '目标原欢迎', enabled: true, version: 0 },
        })
        await execute({
          action: 'save-welcome',
          storeId: source,
          values: { text: '来源欢迎语', enabled: true, version: 0 },
        })

        // 通过真实向导配置来源店：风格、物流并最终统一保存。
        log('source-welcome-saved')
        await seedSettingsProgress(source)
        await load('/shop/manage?panel=shops')
        await wait(
          `Boolean(document.querySelector(${JSON.stringify(`.shop-card[data-store="${source}"] [data-action="resume-onboarding"]`)}))`,
        )
        await win.webContents.executeJavaScript(
          `document.querySelector(${JSON.stringify(`.shop-card[data-store="${source}"] [data-action="resume-onboarding"]`)}).click()`,
        )
        log('source-wizard-open')
        await wait(`Boolean(document.querySelector('.wizard-step[aria-current="step"]'))`)
        await selectSetupStep('客服风格')
        await wait(`Boolean(document.querySelector('[data-style="practical"]'))`)
        await win.webContents.executeJavaScript(
          `document.querySelector('[data-style="practical"]').click()`,
        )

        await selectSetupStep('物流与发货')
        await wait(`Boolean(document.querySelector('[aria-label="发货地"]'))`)
        await chooseSelect('发货地', '浙江')
        await chooseSelect('常用快递', '顺丰速运')
        await chooseRadio('支持指定快递', '否')
        await chooseRadio('发货时效', '24小时内')
        await chooseRadio('提供运费险', '否')
        await selectSetupStep('售后政策')
        await wait(`Boolean(document.querySelector('[data-save]'))`)
        log('source-save-click')
        await win.webContents.executeJavaScript(`document.querySelector('[data-save]').click()`)
        await wait(`Boolean(document.querySelector('.finish-actions button'))`)
        await clickText('.finish-actions button', '确认并保存')
        await wait(`document.body.innerText.includes('设置完成')`)
        await clickText('.new-store-content button', '返回店铺首页')
        await wait(`!document.querySelector('.shop-setup-page')`)
        log('source-saved')
        const sourceBefore = await snapshot()
        const profilesBefore = await execute({ action: 'list-model-profiles' })
        const sourceProfileId = (profilesBefore.data.bindings as Record<string, string>)[source]
        assert.ok(sourceProfileId)
        const sourcePrompt = (
          profilesBefore.data.profiles as { id: string; prompt: string }[]
        ).find((row) => row.id === sourceProfileId)?.prompt
        assert.ok(sourcePrompt)

        // 目标店打开复用弹窗，跨平台提醒、来源名称与四类默认全选。
        log('target-wizard-click')
        await seedSettingsProgress(target)
        await load('/shop/manage?panel=shops')
        await wait(
          `Boolean(document.querySelector(${JSON.stringify(`.shop-card[data-store="${target}"] [data-action="resume-onboarding"]`)}))`,
        )
        await win.webContents.executeJavaScript(
          `document.querySelector(${JSON.stringify(`.shop-card[data-store="${target}"] [data-action="resume-onboarding"]`)}).click()`,
        )
        await wait(`Boolean(document.querySelector('.shop-setup-page'))`)
        await wait(`Boolean(document.querySelector('[data-reuse-open]:not([disabled])'))`)
        await win.webContents.executeJavaScript(
          `document.querySelector('[data-reuse-open]').click()`,
        )
        await wait(`Boolean(document.querySelector('.reuse-dialog'))`)
        log('reuse-dialog-open')
        assert.equal(
          await win.webContents.executeJavaScript(
            `document.querySelectorAll('.reuse-options .el-checkbox').length`,
          ),
          4,
        )
        await win.webContents.executeJavaScript(
          `document.querySelector('[data-reuse-source] .el-select__wrapper').click()`,
        )
        await wait(
          `Array.from(document.querySelectorAll('.el-select-dropdown__item')).some(node => node.textContent.trim().includes('复用来源测试店'))`,
        )
        await win.webContents.executeJavaScript(
          `(() => {const node=Array.from(document.querySelectorAll('.el-select-dropdown__item')).find(el=>el.textContent.trim().includes('复用来源测试店')); if(!node) throw Error('缺少来源选项'); node.click()})()`,
        )
        log('reuse-source-clicked')
        await wait(`Boolean(document.querySelector('[data-reuse-source-name]'))`)
        fs.mkdirSync(path.resolve('.local/artifacts/desktop'), { recursive: true })
        fs.writeFileSync(
          path.resolve('.local/artifacts/desktop/shop-setup-reuse-dialog.png'),
          (await win.webContents.capturePage()).toPNG(),
        )
        assert.equal(
          await win.webContents.executeJavaScript(
            `document.querySelector('.reuse-dialog').innerText.includes('平台不同')`,
          ),
          true,
        )
        await win.webContents.executeJavaScript(
          `document.querySelector('[data-reuse-apply]').click()`,
        )
        // 目标店规则若已有全局提示词，则需用户明确确认替换。
        if (
          await win.webContents.executeJavaScript(
            `Boolean(document.querySelector('.reuse-dialog [data-reuse-confirm]'))`,
          )
        ) {
          await win.webContents.executeJavaScript(
            `document.querySelector('.reuse-dialog [data-reuse-confirm]').click()`,
          )
          await win.webContents.executeJavaScript(
            `document.querySelector('[data-reuse-apply]').click()`,
          )
        }
        await wait(`!document.querySelector('.reuse-dialog')`)
        log('reuse-applied')
        await wait(`Boolean(document.querySelector('[data-style="practical"]'))`)
        assert.equal(
          await win.webContents.executeJavaScript(
            `document.querySelector('[data-style="practical"]').getAttribute('aria-pressed')`,
          ),
          'true',
        )
        await selectSetupStep('接待设置')
        await wait(`Boolean(document.querySelector('textarea[aria-label="文字欢迎语"]'))`)
        log('target-step3')
        assert.equal(
          await win.webContents.executeJavaScript(
            `document.querySelector('textarea[aria-label="文字欢迎语"]').value`,
          ),
          '来源欢迎语',
        )
        assert.equal(
          await win.webContents.executeJavaScript(
            `document.querySelectorAll('.reception-settings .reception-deferred').length`,
          ),
          2,
        )
        assert.equal(
          await win.webContents.executeJavaScript(
            `Array.from(document.querySelectorAll('.reception-settings .runtime-page'))[1].querySelectorAll('button').length>0 && Array.from(Array.from(document.querySelectorAll('.reception-settings .runtime-page'))[1].querySelectorAll('button')).some(b=>b.textContent.trim()==='保存配置')`,
          ),
          false,
        )
        assert.equal(
          await win.webContents.executeJavaScript(
            `document.querySelector('.reception-settings').innerText.includes('全局')`,
          ),
          false,
        )
        fs.writeFileSync(
          path.resolve('.local/artifacts/desktop/shop-keywords-per-store.png'),
          (await win.webContents.capturePage()).toPNG(),
        )
        await setInput('文字欢迎语', '复用后欢迎语')
        log('target-welcome-edited')
        await selectSetupStep('售后政策')
        await wait(`Boolean(document.querySelector('[data-save]'))`)
        log('target-save-click')
        const previousWelcome = (await snapshot()).welcomeByStore[target]!
        await execute({
          action: 'save-welcome',
          storeId: target,
          values: { ...previousWelcome, text: '其他入口更新的欢迎语' },
        })
        await new Promise((resolve) => setTimeout(resolve, 200))
        await win.webContents.executeJavaScript(`document.querySelector('[data-save]').click()`)
        await wait(`Boolean(document.querySelector('.finish-actions button'))`)
        await clickText('.finish-actions button', '确认并保存')
        await wait(`Boolean(document.querySelector('[data-reuse-refresh-baseline]'))`)
        await win.webContents.executeJavaScript(
          `document.querySelector('[data-reuse-refresh-baseline]').click()`,
        )
        await wait(`Boolean(document.querySelector('.el-message-box'))`)
        await new Promise((resolve) => setTimeout(resolve, 250))
        fs.writeFileSync(
          path.resolve('.local/artifacts/desktop/shop-setup-reuse-conflict.png'),
          (await win.webContents.capturePage()).toPNG(),
        )
        console.log(
          'confirmation-layer',
          await win.webContents.executeJavaScript(
            `(() => {const dialog=document.querySelector('.el-message-box');const r=dialog.getBoundingClientRect();return JSON.stringify({rect:r.toJSON(),overlay:document.querySelector('.el-overlay-message-box')?.parentElement?.outerHTML.slice(0,240),hit:document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.outerHTML.slice(0,240)})})()`,
          ),
        )
        assert.equal(
          await win.webContents.executeJavaScript(
            `(() => {const dialog=document.querySelector('.el-message-box');const r=dialog.getBoundingClientRect();return Boolean(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.closest('.el-message-box'))})()`,
          ),
          true,
          '冲突确认框必须显示在店铺向导上方并可点击',
        )
        const cancel = `document.querySelector('.el-message-box__btns button').click()`
        await win.webContents.executeJavaScript(cancel)
        await wait(`!document.querySelector('.el-message-box')`)
        assert.equal((await snapshot()).welcomeByStore[target]?.text, '其他入口更新的欢迎语')
        await win.webContents.executeJavaScript(
          `document.querySelector('[data-reuse-refresh-baseline]').click()`,
        )
        await wait(`Boolean(document.querySelector('.el-message-box'))`)
        await win.webContents.executeJavaScript(
          `Array.from(document.querySelectorAll('.el-message-box__btns button')).at(-1).click()`,
        )
        await wait(`document.body.innerText.includes('设置完成')`).catch(async (cause) => {
          const detail = await win.webContents.executeJavaScript(
            "document.querySelector('.shop-setup-page')?.innerText?.slice(-1200)",
          )
          throw new Error(`复用冲突重试未完成：${detail}`, { cause })
        })

        const after = await snapshot()
        assert.equal(after.welcomeByStore[target]?.text, '复用后欢迎语')
        assert.equal(after.welcomeByStore[target]?.enabled, true)
        assert.equal(after.welcomeByStore[target]?.version, 3)
        assert.deepEqual(after.receptionKeywordsByStore[target], keywords)
        assert.deepEqual(after.pacingByStore[target], interval)
        assert.deepEqual(after.config.safety, initial.config.safety)
        assert.deepEqual(
          after.receptionKeywordsByStore[source],
          sourceBefore.receptionKeywordsByStore[source],
        )
        assert.deepEqual(after.pacingByStore[source], sourceBefore.pacingByStore[source])
        assert.deepEqual(after.welcomeByStore[source], sourceBefore.welcomeByStore[source])
        assert.deepEqual(after.handoffByStore[source], sourceBefore.handoffByStore[source])
        const profilesAfter = await execute({ action: 'list-model-profiles' })
        assert.equal(
          (profilesAfter.data.profiles as { id: string; prompt: string }[]).find(
            (row) => row.id === sourceProfileId,
          )?.prompt,
          sourcePrompt,
        )
        const targetProfileId = (profilesAfter.data.bindings as Record<string, string>)[target]
        assert.ok(targetProfileId)
        const targetPrompt = (profilesAfter.data.profiles as { id: string; prompt: string }[]).find(
          (row) => row.id === targetProfileId,
        )?.prompt
        assert.ok(targetPrompt)
        assert.ok(targetPrompt.includes('浙江'))
        assert.ok(targetPrompt.includes('24小时内'))
        assert.ok(after.stores.every((store) => !store.aiEnabled))
        fs.writeFileSync(
          path.resolve('.local/artifacts/desktop/shop-setup-reuse.png'),
          (await win.webContents.capturePage()).toPNG(),
        )
        await clickText('.new-store-content button', '返回店铺首页')
        const more = JSON.stringify(`[data-store="${target}"] .store-more`)
        await wait(`Boolean(document.querySelector(${more}))`)
        await win.webContents.executeJavaScript(`document.querySelector(${more}).click()`)
        await clickText('.el-dropdown__popper[aria-hidden="false"] [role="menuitem"]', '知识库')
        const context = (await win.webContents.executeJavaScript(
          `window.yunduoDesktop.knowledge.context()`,
        )) as import('../src/shared/contracts/knowledge-client').KnowledgeWindowContext
        assert.equal(context.storeId, target)
        assert.equal(context.tab, 'products')
        // The isolated harness retains the supported standalone knowledge adapter.
        let knowledgePage: BrowserWindow | undefined
        for (let attempt = 0; attempt < 80; attempt++) {
          knowledgePage = BrowserWindow.getAllWindows().find((window) =>
            window.webContents.getURL().includes('#/knowledge'),
          )
          if (
            knowledgePage &&
            (await knowledgePage.webContents.executeJavaScript(
              `document.body.innerText.includes('复用目标测试店') && !document.body.innerText.includes('正在读取当前店铺')`,
            ))
          )
            break
          await new Promise((resolve) => setTimeout(resolve, 50))
        }
        assert.ok(knowledgePage)
        assert.ok(
          await knowledgePage.webContents.executeJavaScript(
            `document.body.innerText.includes('复用目标测试店') && !document.body.innerText.includes('正在读取当前店铺')`,
          ),
        )
        const knowledgeAfter = await snapshot()
        assert.equal(knowledgeAfter.selection.storeId, target)
        assert.deepEqual(knowledgeAfter.welcomeByStore[target], after.welcomeByStore[target])
        assert.ok(knowledgeAfter.stores.every((store) => !store.aiEnabled))
        fs.writeFileSync(
          path.resolve('.local/artifacts/desktop/shop-setup-continue-knowledge.png'),
          (await knowledgePage.webContents.capturePage()).toPNG(),
        )
      } finally {
        await win.webContents.executeJavaScript(
          `document.querySelector('.shop-setup-page [data-dismiss]')?.click()`,
        )
        for (const window of BrowserWindow.getAllWindows())
          if (window !== win && window.webContents.getURL().includes('#/knowledge'))
            window.destroy()
        for (const storeId of created)
          await execute({ action: 'remove-store', storeId, values: { confirmed: true } })
        const after = await snapshot()
        assert.ok(created.every((storeId) => !after.stores.some((store) => store.id === storeId)))
        if (previousStoreId && after.stores.some((store) => store.id === previousStoreId)) {
          await execute({ action: 'select-store', storeId: previousStoreId })
        }
      }
    })
    await check('business:context-compression-16k-to-8k', '/logs', async () => {
      const before = calls.length
      const previousTraces = new Set((await snapshot()).review.traces.map((trace) => trace.id))
      await execute({
        action: 'start-training',
        storeId: storeA,
        values: {
          question: '上下文压缩测试最后诉求',
          history: Array.from({ length: 16 }, (_, i) => ({
            from: i % 2 ? 'seller' : 'buyer',
            content: i < 12 ? '订单资料与未解决事项记录。'.repeat(110) : `最近原文${i}`,
          })),
        },
      })
      assert.equal(calls.length - before, 2, '应依次调用摘要与最终回复')
      const wire = modelMessagesSchema.parse(calls.at(-1)?.messages)
      assert.ok(estimateContextTokens(wire) <= 8192)
      assert.ok(JSON.stringify(wire).includes('上下文压缩测试最后诉求'))
      const traces = (await snapshot()).review.traces.filter(
        (trace) => !previousTraces.has(trace.id),
      )
      const final = traces.find((trace) => trace.purpose === 'reply' && trace.storeId === storeA)
      assert.equal(final?.compression?.triggered, true)
      assert.ok((final?.compression?.beforeTokens || 0) >= 16384)
      assert.ok((final?.compression?.afterTokens || Infinity) <= 8192)
      assert.ok(traces.some((t) => t.purpose === 'compression'))
      await load('/logs')
      assert.ok(final)
      await win.webContents.executeJavaScript(`document.querySelector('#tab-logs').click()`)
      const sessionKey = JSON.stringify([final.storeId, final.uid])
      await win.webContents.executeJavaScript(
        `Array.from(document.querySelectorAll('[data-session-key]')).find(row => row.dataset.sessionKey === ${JSON.stringify(sessionKey)})?.click()`,
      )
      await wait(
        `Array.from(document.querySelectorAll('[data-trace-id]')).some(row => row.dataset.traceId === ${JSON.stringify(final.id)})`,
      )
      await win.webContents.executeJavaScript(
        `Array.from(document.querySelectorAll('[data-trace-id]')).find(row => row.dataset.traceId === ${JSON.stringify(final.id)})?.querySelector('.message-details-button').click()`,
      )
      await wait(`Boolean(document.querySelector('.message-detail .trace-card'))`)
      assert.equal(
        await win.webContents.executeJavaScript(
          `Array.from(document.querySelectorAll('article.logs-card')).some(card => card.querySelector('.trace-timing')?.textContent.includes('AI 回复耗时') && card.textContent.includes('上下文压缩测试最后诉求') && card.textContent.includes('已压缩'))`,
        ),
        true,
      )
      await win.webContents.executeJavaScript(
        `Array.from(document.querySelectorAll('.trace-card')).find(card => card.textContent.includes('上下文压缩测试最后诉求') && card.textContent.includes('已压缩'))?.querySelector('.trace-technical > summary')?.click()`,
      )
      await win.webContents.executeJavaScript(
        `new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))`,
      )
      const shot = await win.webContents.capturePage()
      fs.writeFileSync(
        path.resolve('.local/artifacts/desktop/context-compression.png'),
        shot.toPNG(),
      )
    })
    await check('business:logs-floating-window', '/', async () => {
      await load('/')
      await win.webContents.executeJavaScript(
        `document.querySelector('[aria-label="回复监控"]').click()`,
      )
      let monitor: BrowserWindow | undefined
      for (let i = 0; i < 400; i++) {
        monitor = BrowserWindow.getAllWindows().find(
          (w) => w !== win && w.webContents.getURL().endsWith('#/reply-monitor'),
        )
        if (
          monitor &&
          !monitor.webContents.isLoading() &&
          (await monitor.webContents.executeJavaScript(
            `Boolean(document.querySelector('[data-action="logs"]'))`,
          ))
        )
          break
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      assert.ok(monitor, '回复监控没有创建')
      await monitor.webContents.executeJavaScript(
        `document.querySelector('[data-action="logs"]').click()`,
      )
      const traceIds = (await snapshot()).review.traces.map((trace) => trace.id)
      assert.ok(traceIds.length > 0, '日志悬浮窗需要已有的隔离训练记录')
      let popup: BrowserWindow | undefined
      for (let i = 0; i < 400; i++) {
        popup = BrowserWindow.getAllWindows().find(
          (w) => w !== win && w.webContents.getURL().includes('/logs'),
        )
        if (popup && !popup.webContents.isLoading()) break
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      assert.ok(popup, '日志悬浮窗没有创建')
      try {
        for (let i = 0; i < 400 && !popup.isVisible(); i++)
          await new Promise((resolve) => setTimeout(resolve, 50))
        assert.equal(popup.isVisible(), true, '日志悬浮窗应在20秒内显示')
        assert.equal(popup.isAlwaysOnTop(), false, '接待日志默认不置顶')
        const ready = `document.querySelector('.logs-header h1')?.textContent.trim() === '接待日志' && Array.from(document.querySelectorAll('[role="tab"]')).some(tab => tab.textContent.startsWith('发送确认（'))`
        for (let i = 0; i < 400; i++) {
          if (await popup.webContents.executeJavaScript(ready)) break
          await new Promise((resolve) => setTimeout(resolve, 50))
        }
        assert.equal(
          await popup.webContents.executeJavaScript(ready),
          true,
          '日志悬浮窗应在20秒内挂载AI发送确认页面',
        )
        await execute({ action: 'open-runtime-logs' })
        assert.equal(
          BrowserWindow.getAllWindows().filter((w) => w.webContents.getURL().includes('/logs'))
            .length,
          1,
        )
        const shot = await popup.webContents.capturePage()
        fs.writeFileSync(path.resolve('.local/artifacts/desktop/logs-floating.png'), shot.toPNG())
        await assert.rejects(
          execute({ action: 'review-reply', values: { id: randomUUID(), approve: true } }),
        )
      } finally {
        popup.destroy()
      }
      const remainingTraces = new Set((await snapshot()).review.traces.map((trace) => trace.id))
      assert.ok(
        traceIds.every((id) => remainingTraces.has(id)),
        '关窗不应清除本次运行日志',
      )
    })
    await check('business:generic-phrases-in-actual-model-context', '/shop/manage', async () => {
      const before = calls.length
      await execute({
        action: 'start-training',
        storeId: storeA,
        values: { question: '物流不动了', history: [] },
      })
      assert.equal(calls.length, before + 1, '短上下文不额外发起话术模型请求')
      const body = JSON.stringify(calls.at(-1))
      assert.ok(body.includes('[通用客服表达参考]'))
      assert.ok(body.includes('物流未更新'))
      assert.ok(body.includes('不是商品、订单或商家政策知识'))
      const traces = (await snapshot()).review.traces
      assert.ok(
        traces.some((trace) => JSON.stringify(trace.messages).includes('[通用客服表达参考]')),
      )
    })
    await check('business:welcome-timing-settings', '/shop/manage', async () => {
      // 临时工作区的离线店铺记录用于验证媒体规则落盘；不打开平台或发送消息。
      // A selected standalone check has no previous route to initialize the preload bridge.
      await load('/')
      const previousStoreId = (await snapshot()).selection.storeId
      const fixture = await execute({
        action: 'add-store',
        values: { platform: 'pdd-web', storeName: '欢迎设置验证店' },
      })
      const storeId = String(fixture.data.id)
      try {
        await execute({ action: 'select-store', storeId })
        await load('/shop/manage?panel=shops')
        await wait(`Boolean(document.querySelector('[data-panel="welcome"]'))`)
        await win.webContents.executeJavaScript(
          `document.querySelector(${JSON.stringify(`.shop-card[data-store="${storeId}"] [data-panel="welcome"]`)}).click()`,
        )
        await wait(
          `Boolean(document.querySelector('.welcome-toggle input[aria-label="启用本店新会话欢迎"]'))`,
        )
        assert.ok(
          await win.webContents.executeJavaScript(
            `Array.from(document.querySelectorAll('.reception-settings h1')).some((el) => el.textContent === '进店欢迎')`,
          ),
        )
        assert.equal(
          await win.webContents.executeJavaScript(
            `document.body.innerText.includes('此配置在新会话首次 AI')`,
          ),
          false,
        )
        assert.equal(
          await win.webContents.executeJavaScript(
            `Array.from(document.querySelectorAll('.reception-settings button')).some((button) => button.textContent === '载入最新配置')`,
          ),
          false,
        )
        assert.equal(
          await win.webContents.executeJavaScript(
            `Boolean(document.querySelector('.welcome-toggle[data-no-drag]'))`,
          ),
          true,
        )
        assert.equal(
          await win.webContents.executeJavaScript(
            `document.querySelector('.welcome-panel').querySelectorAll('input[aria-label^="欢迎延迟"]').length`,
          ),
          0,
        )
        await setInput('文字欢迎语', '文字欢迎夹具')
        await win.webContents.executeJavaScript(
          `(() => {const input=document.querySelector('textarea[aria-label="文字欢迎语"]'); input.focus(); input.blur()})()`,
        )
        await wait(
          `window.yunduoDesktop.backendSnapshot().then((s) => s.welcomeByStore[${JSON.stringify(storeId)}]?.text === '文字欢迎夹具')`,
        )
        await win.webContents.executeJavaScript(
          `document.querySelector('.welcome-toggle input[aria-label="启用本店新会话欢迎"]').click()`,
        )
        await wait(
          `window.yunduoDesktop.backendSnapshot().then((s) => s.welcomeByStore[${JSON.stringify(storeId)}]?.enabled === true)`,
        )
        const saved = await snapshot()
        const welcome = saved.welcomeByStore[storeId]
        assert.equal(welcome?.enabled, true)
        assert.equal(welcome?.text, '文字欢迎夹具')
        assert.ok(
          await win.webContents.executeJavaScript(
            `Array.from(document.querySelectorAll('.el-message')).some((el)=>el.textContent.includes('保存成功'))`,
          ),
        )
        assert.equal(
          await win.webContents.executeJavaScript(
            `Array.from(document.querySelector('.welcome-panel').querySelectorAll('button')).some((el)=>['保存配置','保存接待规则'].includes(el.textContent.trim()))`,
          ),
          false,
        )
        // 外部更新模拟另一窗口保存：当前草稿必须保留，只能点“重新载入”才替换。
        await execute({
          action: 'save-welcome',
          storeId,
          values: {
            text: '外部更新欢迎',
            enabled: true,
            version: welcome!.version,
            delayMinSeconds: 5,
            delayMaxSeconds: 9,
          },
        })
        const panel = `document.querySelector('[aria-label="文字欢迎语"]').closest('.runtime-page')`
        await wait(`${panel}.innerText.includes('配置已更新')`)
        assert.equal(
          await win.webContents.executeJavaScript(
            `${panel}.querySelector('textarea[aria-label="文字欢迎语"]').value`,
          ),
          '文字欢迎夹具',
        )
        assert.equal(
          await win.webContents.executeJavaScript(
            `Array.from(${panel}.querySelectorAll('button')).some((button) => button.textContent === '重新载入')`,
          ),
          true,
        )
        await win.webContents.executeJavaScript(
          `Array.from(${panel}.querySelectorAll('button')).find((button) => button.textContent === '重新载入').click()`,
        )
        await wait(
          `${panel}.querySelector('textarea[aria-label="文字欢迎语"]').value === '外部更新欢迎'`,
        )
        const mediaSummary = `Array.from(${panel}.querySelectorAll('details > summary')).find(el=>el.textContent.trim().includes('欢迎图片与视频'))`
        assert.equal(
          await win.webContents.executeJavaScript(`(${mediaSummary}).parentElement.open`),
          false,
        )
        await win.webContents.executeJavaScript(`(${mediaSummary}).click()`)
        // 只验证规则保存，不准备、批准或执行任何媒体发送。
        const mediaSnapshot = `window.yunduoDesktop.receptionSnapshot(${JSON.stringify(saved.workspaceId)})`
        await win.webContents.executeJavaScript(
          `Array.from(${panel}.querySelectorAll('button')).find(el=>el.textContent.trim()==='添加媒体').click()`,
        )
        await wait(`Boolean(${panel}.querySelector('input[type="url"]'))`)
        await win.webContents.executeJavaScript(
          `(() => {const input=${panel}.querySelector('input[type="url"]'); input.value='https://example.invalid/welcome.png'; input.dispatchEvent(new Event('input',{bubbles:true})); input.focus(); input.blur()})()`,
        )
        await wait(
          `${mediaSnapshot}.then(s=>s.rules.some(rule=>rule.storeId===${JSON.stringify(storeId)}&&rule.actions.some(action=>action.url==='https://example.invalid/welcome.png')))`,
        )
        await win.webContents.executeJavaScript(
          `Array.from(${panel}.querySelectorAll('button')).find(el=>el.textContent.trim()==='移除此媒体').click()`,
        )
        await wait(
          `${mediaSnapshot}.then(s=>!s.rules.some(rule=>rule.storeId===${JSON.stringify(storeId)}&&rule.trigger==='visitor'))`,
        )
        await win.webContents.executeJavaScript(
          `${panel}.scrollIntoView({block:'center'}); new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))`,
        )
        fs.mkdirSync(path.resolve('.local/artifacts/desktop'), { recursive: true })
        fs.writeFileSync(
          path.resolve('.local/artifacts/desktop/welcome-timing-settings.png'),
          (await win.webContents.capturePage()).toPNG(),
        )
        await selectSetupStep('售后政策')
        await wait(
          `Boolean(document.querySelector('.after-sales-form .conditional-field textarea'))`,
        )
        const layout = await win.webContents.executeJavaScript(`(() => {
          const row = Array.from(document.querySelectorAll('.after-sales-form .field-section')).find(el => el.querySelector('textarea'))
          const options = row.querySelector('.el-radio-group').getBoundingClientRect()
          const input = row.querySelector('textarea').getBoundingClientRect()
          return { width: row.clientWidth, left: input.left, right: options.right }
        })()`)
        if (layout.width >= 700)
          assert.ok(layout.left >= layout.right, '宽屏售后说明应位于是/否选项右侧')
      } finally {
        await execute({ action: 'remove-store', storeId, values: { confirmed: true } })
        const after = await snapshot()
        assert.ok(!after.stores.some((store) => store.id === storeId))
        if (previousStoreId && after.stores.some((store) => store.id === previousStoreId))
          await execute({ action: 'select-store', storeId: previousStoreId })
      }
    })
    await check('business:knowledge-profiles-welcome-vision', '/shop/manage', async () => {
      const pack = await execute({
        action: 'save-intent-pack',
        values: {
          name: '隔离问答',
          enabled: true,
          storeIds: [storeA],
          productIds: [],
          entries: [
            { question: '保修多久', keywords: ['保修'], answer: '仅本店测试知识', enabled: true },
          ],
        },
      })
      assert.equal(pack.data.version, 1)
      const profile = await execute({
        action: 'save-model-profile',
        values: { name: '测试规则', prompt: 'fixture-only-system-rule', maxReplyChars: 200 },
      })
      const profiles = await execute({ action: 'list-model-profiles' })
      await execute({
        action: 'bind-model-profile',
        storeId: storeA,
        values: { profileId: profile.data.id, revision: profiles.data.revision },
      })
      await execute({
        action: 'save-welcome',
        storeId: storeA,
        values: { text: '欢迎测试', enabled: true, version: 0 },
      })
      await assert.rejects(
        execute({
          action: 'save-welcome',
          storeId: storeA,
          values: { text: '旧版本', enabled: true, version: 0 },
        }),
      )
      await execute({
        action: 'save-vision-settings',
        storeId: storeA,
        values: { enabled: true, version: 0 },
      })
      const result = await execute({
        action: 'start-training',
        storeId: storeA,
        values: {
          question: '图中是什么',
          images: ['https://images.example.com/fixture.png'],
          history: [],
        },
      })
      assert.equal(result.data.reply, '本机模型夹具回复')
      const captured = JSON.stringify(calls.at(-1))
      assert.ok(captured.includes('image_url'))
      assert.equal(calls.at(-1)?.model, 'fixture-custom-multimodal')
      assert.ok(captured.includes('fixture-only-system-rule'))
      const s = await snapshot()
      assert.equal(s.stores.find((row) => row.id === storeA)?.aiEnabled, false)
      assert.equal(s.welcomeByStore[storeA].version, 1)
      await load('/shop/manage?panel=image')
      await wait(
        `document.querySelector('.model-facts')?.textContent.includes('fixture-custom-multimodal')`,
      )
      assert.equal(
        await win.webContents.executeJavaScript(
          `document.body.innerText.includes('请在模型设置连接 Qwen3-VL')`,
        ),
        false,
      )
      const visionSwitch = await win.webContents.executeJavaScript(
        `Boolean(document.querySelector('.image-settings .el-switch:not(.is-disabled)'))`,
      )
      assert.equal(visionSwitch, true)
      const shot = await win.webContents.capturePage()
      fs.writeFileSync(
        path.resolve('.local/artifacts/desktop/image-current-model.png'),
        shot.toPNG(),
      )
    })
    await check('business:knowledge-product-editor', '/knowledge', async () => {
      await load('/')
      let current = await snapshot()
      let shop = current.stores.find((row) => row.id === storeA)?.id ?? current.stores[0]?.id
      if (!shop) {
        const added = await execute({
          action: 'add-store',
          values: { platform: 'sim-local', storeName: '商品资料隔离店' },
        })
        shop = String(added.data.id)
        storeA = shop
      }
      await execute({ action: 'select-store', storeId: shop })
      current = await snapshot()
      const productId = `profile-fixture-${Date.now()}`
      const canonical = (await options.knowledge({
        workspaceId: current.workspaceId,
        operation: 'command',
        command: {
          type: 'save-canonical',
          canonical: { title: '商品资料编辑隔离标题', code: 'PROFILE-CODE' },
        },
      })) as import('../src/shared/contracts/knowledge').CanonicalProduct
      const binding = (await options.knowledge({
        workspaceId: current.workspaceId,
        operation: 'command',
        command: {
          type: 'bind-product',
          binding: {
            canonicalId: canonical.id,
            storeId: shop,
            productId,
            title: '商品资料编辑隔离标题',
          },
        },
      })) as import('../src/shared/contracts/knowledge').ProductBinding
      const originalBounds = win.getBounds()
      const wasMaximized = win.isMaximized()
      const originalZoom = win.webContents.getZoomFactor()
      const callsBefore = calls.length
      try {
        await load('/knowledge')
        // 知识窗口上下文是全局共享的：全量套件前面打开过别的店铺，嵌入页会跟随旧租约。
        // 用产品自己的店铺下拉切回目标店铺，避免本用例依赖其他用例留下的选择。
        await wait(`Boolean(document.querySelector('[data-testid="knowledge-store"]'))`)
        const selectedStore = (await win.webContents.executeJavaScript(
          `document.querySelector('[data-testid="knowledge-store"]').dataset.storeId`,
        )) as string
        if (selectedStore !== shop) {
          const option = JSON.stringify(`.knowledge-store-option[data-store-id="${shop}"]`)
          await win.webContents.executeJavaScript(
            `document.querySelector('.knowledge-store-select .el-select__wrapper').click()`,
          )
          await wait(`Boolean(document.querySelector(${option}))`)
          await win.webContents.executeJavaScript(`document.querySelector(${option}).click()`)
        }
        await wait(
          `Array.from(document.querySelectorAll('[data-testid="product-edit"]')).some(button => button.closest('.knowledge-card')?.textContent.includes(${JSON.stringify(productId)}))`,
        )
        await win.webContents.executeJavaScript(
          `(()=>{const card=Array.from(document.querySelectorAll('.knowledge-card')).find(node=>node.textContent.includes(${JSON.stringify(productId)}));card.querySelector('[data-testid="product-edit"]').click()})()`,
        )
        await wait(`Boolean(document.querySelector('.knowledge-product-profile'))`)
        const opened = (await win.webContents.executeJavaScript(`(()=>{
          const dialog=document.querySelector('.product-editor-workspace');
          const rect=dialog.getBoundingClientRect();
          return {width:rect.width,height:rect.height,innerWidth:window.innerWidth,innerHeight:window.innerHeight,
            focus:document.activeElement?.getAttribute('aria-label')||''}
        })()`)) as {
          width: number
          height: number
          innerWidth: number
          innerHeight: number
          focus: string
        }
        assert.equal(opened.focus, 'AI上下文')
        assert(opened.width <= Math.min(1280, opened.innerWidth - 16) + 1)
        assert(opened.height <= Math.min(860, opened.innerHeight - 16) + 1)
        assert.equal(
          await win.webContents.executeJavaScript(
            `document.querySelector('[aria-label="商品标题"]').readOnly`,
          ),
          true,
        )
        await setInput('AI上下文', '隔离验收商品文案，包含尺码与材质说明。')
        assert.equal(
          await win.webContents.executeJavaScript(
            `document.querySelector('.knowledge-product-profile-gallery').textContent.includes('暂无平台商品图')
            && !document.querySelector('[data-testid="add-product-images"]')`,
          ),
          true,
        )
        await win.webContents.executeJavaScript(
          `(()=>{const button=Array.from(document.querySelectorAll('.knowledge-product-profile-footer button')).find(node=>node.textContent.trim()==='保存');button.click()})()`,
        )
        await wait(`!document.querySelector('.knowledge-product-profile')`)
        await wait(`document.activeElement?.getAttribute('data-testid') === 'product-edit'`)
        const saved = (await options.knowledge({
          workspaceId: current.workspaceId,
          operation: 'product-profile',
          storeId: shop,
          bindingId: binding.id,
        })) as import('../src/shared/contracts/knowledge-product-profile').KnowledgeProductProfile
        assert.equal(saved.title, '商品资料编辑隔离标题')
        assert.equal(saved.binding.title, '商品资料编辑隔离标题')
        assert.equal(saved.binding.revision, binding.revision)
        assert.equal(saved.manualPrice, '')
        assert.equal(saved.copy, '隔离验收商品文案，包含尺码与材质说明。')
        assert.equal(saved.images.length, 0)
        assert.equal(saved.copySource, 'manual')
        assert.equal(calls.length, callsBefore, '商品资料保存不能调用模型')
        win.setSize(1280, 900)
        await new Promise((resolve) => setTimeout(resolve, 100))
        fs.mkdirSync(path.resolve('.local/artifacts/desktop'), { recursive: true })
        fs.writeFileSync(
          path.resolve('.local/artifacts/desktop/knowledge-product-editor-list.png'),
          (await win.webContents.capturePage()).toPNG(),
        )
        await win.webContents.executeJavaScript(
          `(()=>{const card=Array.from(document.querySelectorAll('.knowledge-card')).find(node=>node.textContent.includes(${JSON.stringify(productId)}));card.querySelector('[data-testid="product-edit"]').click()})()`,
        )
        await wait(`Boolean(document.querySelector('.knowledge-product-profile'))`)
        await new Promise((resolve) => setTimeout(resolve, 100))
        fs.mkdirSync(path.resolve('.local/artifacts/desktop'), { recursive: true })
        fs.writeFileSync(
          path.resolve('.local/artifacts/desktop/knowledge-product-editor-desktop.png'),
          (await win.webContents.capturePage()).toPNG(),
        )
        assert.equal(
          await win.webContents.executeJavaScript(
            `document.documentElement.scrollWidth<=window.innerWidth+1`,
          ),
          true,
        )
        await win.webContents.executeJavaScript(
          `(()=>{const button=Array.from(document.querySelectorAll('.knowledge-product-profile-footer button')).find(node=>node.textContent.trim()==='取消');button.click()})()`,
        )
        await wait(`!document.querySelector('.knowledge-product-profile')`)
        if (win.isMaximized()) win.unmaximize()
        win.webContents.setZoomFactor(1.8)
        await new Promise((resolve) => setTimeout(resolve, 150))
        await win.webContents.executeJavaScript(
          `(()=>{const card=Array.from(document.querySelectorAll('.knowledge-card')).find(node=>node.textContent.includes(${JSON.stringify(productId)}));card.querySelector('[data-testid="product-edit"]').click()})()`,
        )
        await wait(`Boolean(document.querySelector('.knowledge-product-profile'))`)
        const narrow = (await win.webContents.executeJavaScript(`(()=>{
          const dialog=document.querySelector('.knowledge-product-profile');
          const grid=document.querySelector('.knowledge-product-profile-grid');
          const rect=dialog.getBoundingClientRect();
          return {width:rect.width,innerWidth:window.innerWidth,
            columns:getComputedStyle(grid).gridTemplateColumns.split(' ').filter(Boolean).length,
            overflow:document.documentElement.scrollWidth>window.innerWidth+1}
        })()`)) as { width: number; innerWidth: number; columns: number; overflow: boolean }
        assert.equal(narrow.columns, 1, JSON.stringify(narrow))
        assert(narrow.width <= narrow.innerWidth)
        assert.equal(narrow.overflow, false)
        fs.writeFileSync(
          path.resolve('.local/artifacts/desktop/knowledge-product-editor-narrow.png'),
          (await win.webContents.capturePage()).toPNG(),
        )
        await win.webContents.executeJavaScript(
          `document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`,
        )
        await wait(`!document.querySelector('.knowledge-product-profile')`)
        await wait(`document.activeElement?.getAttribute('data-testid') === 'product-edit'`)
      } finally {
        win.webContents.setZoomFactor(originalZoom)
        win.setBounds(originalBounds)
        if (wasMaximized) win.maximize()
      }
    })
    await check('business:size-vision-common', '/shop/manage', async () => {
      const log = (step: string) => console.log(`[size-vision] ${step}`)
      const visionFile = path.join(dataDir, 'vision-model.json')
      const visionBefore = fs.existsSync(visionFile) ? fs.readFileSync(visionFile) : null
      let visionDirty = false
      interface VisionView {
        snapshot: {
          mode: string
          baseUrl: string
          model: string
          apiKeyConfigured: boolean
          status: string
          reason: string
        }
        revision: number
      }
      log('start')
      await load('/')
      log('app-loaded')
      const baseline = await snapshot()
      const initialRules = (await execute({ action: 'list-size-rules' })).data as {
        rules: unknown[]
      }
      const initialProfiles = (await execute({ action: 'list-model-profiles' })).data as {
        profiles: unknown[]
        bindings?: Record<string, string>
      }
      const initialProfileBinding = initialProfiles.bindings?.[storeA] ?? ''
      await execute({
        action: 'save-model-settings',
        values: {
          baseUrl,
          model: 'fixture-custom-multimodal',
          apiKey: safeStorage.isEncryptionAvailable() ? 'fixture-only-not-a-provider-key' : '',
          testConnection: true,
        },
      })
      log('text-model-configured')
      assert.ok(storeA, 'size-vision checks require business:ui-add-store + model-settings fixture')
      const store = storeA
      const productId = 'fixture-sku'
      const fixtureProduct = (
        await execute({
          action: 'list-products',
          storeId: store,
          values: { offset: 0, limit: 20 },
        })
      ).data as { items: { productId: string; enabled: boolean }[] }
      assert.ok(
        fixtureProduct.items.some((item) => item.productId === productId),
        `size-vision checks require fixture-sku; got ${fixtureProduct.items.map((item) => item.productId).join(',')}`,
      )
      log('using-existing-store-fixture')
      let profileId = ''
      let createdRuleId = ''
      let visionServer: ReturnType<typeof createServer> | undefined
      let primaryError: unknown
      let cleanupSnapshot: BackendSnapshot | undefined
      let afterRuleCount = 0
      let afterProfileCount = 0
      const cleanupFailures: string[] = []
      const cleanup = async (label: string, job: () => Promise<void>) => {
        try {
          await job()
        } catch (error) {
          cleanupFailures.push(
            `${label}: ${error instanceof Error ? error.message : String(error)}`,
          )
        }
      }
      try {
        const fields = {
          name: '本店上衣尺码',
          enabled: true,
          columns: [
            { id: 'height', name: '身高', kind: 'number' as const, unit: 'cm' as const },
            { id: 'weight', name: '体重', kind: 'number' as const, unit: 'kg' as const },
          ],
          rows: [
            { label: 'M', values: { height: '160~175', weight: '50~65' } },
            { label: 'L', values: { height: '176~185', weight: '66~75' } },
          ],
          advice: '',
          measurements: [
            { name: '身高', unit: 'cm' as const },
            { name: '体重', unit: 'kg' as const },
          ],
          bindings: [{ storeId: store, productId }],
        }
        log('rule-fixture-ready')
        const saved = (await execute({
          action: 'save-size-rule',
          values: { ...fields, expectedRevision: 0 },
        })) as unknown as {
          data: { rule: { id: string; version: number }; revision: number }
        }
        createdRuleId = saved.data.rule.id
        assert.ok(createdRuleId)
        log('size-rule-created')
        await execute({ action: 'select-store', storeId: store })
        await load('/shop/manage?panel=kb')
        log('kb-loaded')
        await wait(`document.body.innerText.includes('本店上衣尺码')`)
        await win.webContents.executeJavaScript(
          `document.querySelector('[aria-label="选择尺码规则 本店上衣尺码"]').click()`,
        )
        await wait(`Boolean(document.querySelector('[aria-label="尺码规则名称"]'))`)
        await setInput('尺码规则名称', '界面编辑尺码')
        await setInput('尺码表格文本', '规格,胸围(cm),衣长(cm)\nM,92~96,64\nL,96~100,66')
        const csvPreview = await execute({
          action: 'preview-size-table',
          values: { table: '规格,胸围(cm),衣长(cm)\nM,92~96,64\nL,96~100,66' },
        })
        assert.equal(csvPreview.data.count, 2)
        await wait(`Boolean(document.querySelector('[aria-label="绑定商品 fixture-sku"]'))`)
        assert.equal(
          await win.webContents.executeJavaScript(
            `Boolean(document.querySelector('[aria-label="绑定商品 fixture-sku"]')?.checked)`,
          ),
          true,
        )
        await wait(`!document.querySelector('.size-rules__form fieldset')?.disabled`)
        assert.equal(
          await win.webContents.executeJavaScript(
            `(() => {const paste=document.querySelector('.size-rules__paste'); if(!paste) return false; paste.open=true; const button=[...paste.querySelectorAll('button')].find(item=>item.textContent.trim()==='预览表格'); if(!button||button.disabled) return false; button.click(); return true;})()`,
          ),
          true,
        )
        await wait(
          `document.querySelectorAll('.size-rules__preview tbody tr').length === 2 && document.querySelector('.size-rules__preview')?.innerText.includes('预览：2 行、2 列')`,
        )
        await win.webContents.executeJavaScript(
          `document.querySelector('.size-rules').scrollIntoView({block:'start'})`,
        )
        await new Promise((resolve) => setTimeout(resolve, 300))
        await win.webContents.executeJavaScript(
          `document.querySelector('.size-rules__form').requestSubmit()`,
        )
        await wait(`document.body.innerText.includes('尺码规则已保存')`)
        log('size-ui-saved')
        fs.mkdirSync(path.resolve('.local/artifacts/desktop'), { recursive: true })
        fs.writeFileSync(
          path.resolve('.local/artifacts/desktop/size-rules-common.png'),
          (await win.webContents.capturePage()).toPNG(),
        )

        const trial = (await options.knowledge({
          workspaceId: (await snapshot()).workspaceId,
          operation: 'trial',
          input: {
            storeId: store,
            productId,
            query: '身高170cm，体重60kg，推荐什么尺码',
          },
        })) as { answer: string }
        log('trial-returned')
        assert.match(trial.answer, /M/)
        assert.doesNotMatch(trial.answer, /XL/)
        const training = await execute({
          action: 'start-training',
          storeId: store,
          values: {
            question: '身高170cm，体重60kg，推荐什么尺码',
            productId,
            history: [],
          },
        })
        log('training-returned')
        assert.match(String(training.data.reply), /M/)
        assert.doesNotMatch(String(training.data.reply), /XL/)

        const profile = await execute({
          action: 'save-model-profile',
          values: { name: '五字店铺限制', prompt: 'fixture-only-system-rule', maxReplyChars: 5 },
        })
        profileId = String(profile.data.id)
        const profiles = await execute({ action: 'list-model-profiles' })
        await execute({
          action: 'bind-model-profile',
          storeId: store,
          values: { profileId, revision: profiles.data.revision },
        })
        const shortTraining = await execute({
          action: 'start-training',
          storeId: store,
          values: {
            question: '身高170cm，体重60kg，推荐什么尺码',
            productId,
            history: [],
          },
        })
        log('short-profile-returned')
        assert.ok(String(shortTraining.data.reply).length <= 5)
        assert.doesNotMatch(String(shortTraining.data.reply), /M|XL/)

        let visionModels = 0,
          visionChats = 0,
          visionAuth = '',
          visionImage = false
        visionServer = createServer(async (request, response) => {
          visionAuth = String(request.headers.authorization || '')
          if (request.url?.endsWith('/models')) {
            visionModels += 1
            response.setHeader('content-type', 'application/json')
            response.end(JSON.stringify({ data: [{ id: 'fixture-vision-model' }] }))
            return
          }
          visionChats += 1
          const body = await new Promise<string>((resolve) => {
            let data = ''
            request.on('data', (chunk) => (data += chunk))
            request.on('end', () => resolve(data))
          })
          visionImage = body.includes('image_url')
          response.setHeader('content-type', 'application/json')
          response.end(JSON.stringify({ choices: [{ message: { content: 'red, blue' } }] }))
        })
        await new Promise<void>((resolve) => visionServer!.listen(0, '127.0.0.1', resolve))
        const visionAddress = visionServer.address()
        assert.ok(visionAddress && typeof visionAddress !== 'string')
        const visionBase = `http://127.0.0.1:${visionAddress.port}`
        const initial = (await execute({ action: 'get-vision-model-settings' }))
          .data as unknown as VisionView
        const expected = (view: VisionView) => ({
          mode: view.snapshot.mode as 'inherit' | 'custom',
          baseUrl: view.snapshot.baseUrl,
          model: view.snapshot.model,
          apiKeyConfigured: view.snapshot.apiKeyConfigured,
          revision: view.revision,
        })
        const savedVision = (
          await execute({
            action: 'save-vision-model-settings',
            values: {
              mode: 'custom',
              baseUrl: visionBase,
              model: 'fixture-vision-model',
              apiKey: 'fixture-vision-key',
              expected: expected(initial),
            },
          })
        ).data as unknown as VisionView
        visionDirty = true
        const probe = await execute({
          action: 'probe-vision-model',
          values: expected(savedVision),
        })
        log('vision-probed')
        assert.equal(probe.data.ok, true)
        const verified = await execute({
          action: 'verify-vision-model',
          values: expected(savedVision),
        })
        log('vision-verified')
        assert.equal(verified.data.status, 'verified')
        assert.equal(visionModels, 1)
        assert.ok(visionChats >= 1)
        assert.equal(visionImage, true)
        assert.match(visionAuth, /fixture-vision-key/)
        const visionSnapshot = (await snapshot()).capabilities.visionModel
        assert.equal(visionSnapshot.status, 'verified')
        assert.equal(JSON.stringify(visionSnapshot).includes('fixture-vision-key'), false)
        assert.equal(primaryAuth.at(-1), 'Bearer fixture-only-not-a-provider-key')
        const visionChatsBeforeText = visionChats
        await execute({
          action: 'start-training',
          storeId: store,
          values: { question: '发货时间', history: [] },
        })
        assert.equal(visionChats, visionChatsBeforeText)

        await load('/shop/manage?panel=shops')
        await wait(
          "!document.body.innerText.includes('客服工单') && !document.body.innerText.includes('工单登记')",
        )
        await load('/shop/manage?panel=workorder')
        await wait("document.body.innerText.includes('店铺与商品')")
        fs.writeFileSync(
          path.resolve('.local/artifacts/desktop/workorder-entry-removed.png'),
          (await win.webContents.capturePage()).toPNG(),
        )
        log('workorder-fallback')
        await load('/shop/manage?panel=image')
        await wait(`Boolean(document.querySelector('[aria-label="图片模型 API Key"]'))`)
        assert.equal(
          await win.webContents.executeJavaScript(
            `document.querySelector('[aria-label="图片模型 API Key"]')?.value`,
          ),
          '',
        )
        assert.equal(
          await win.webContents.executeJavaScript(
            `document.body.innerText.includes('fixture-vision-key')`,
          ),
          false,
        )
        await win.webContents.executeJavaScript(
          `document.querySelector('.vision-model-settings').scrollIntoView({block:'center'})`,
        )
        await new Promise((resolve) => setTimeout(resolve, 300))
        fs.writeFileSync(
          path.resolve('.local/artifacts/desktop/image-settings-safe-key.png'),
          (await win.webContents.capturePage()).toPNG(),
        )
        log('image-settings-mounted')
        fs.writeFileSync(visionFile, '{broken')
        visionDirty = true
        await restart()
        const afterRestart = await snapshot()
        assert.equal(afterRestart.capabilities.visionModel.status, 'stale')
        const ordinary = await execute({
          action: 'start-training',
          storeId: storeA,
          values: { question: '你好', history: [] },
        })
        assert.ok(String(ordinary.data.reply).length > 0)
      } catch (error) {
        primaryError = error
      } finally {
        await cleanup('close vision server', async () => {
          if (visionServer)
            await new Promise<void>((resolve) => visionServer!.close(() => resolve()))
        })
        await cleanup('restore vision file', async () => {
          if (!visionDirty) return
          if (visionBefore === null) fs.rmSync(visionFile, { force: true })
          else fs.writeFileSync(visionFile, visionBefore)
          assert.equal(fs.existsSync(visionFile), visionBefore !== null)
          if (visionBefore !== null) assert.deepEqual(fs.readFileSync(visionFile), visionBefore)
          await restart()
        })
        await cleanup('remove size rule', async () => {
          if (!createdRuleId) return
          const rules = (await execute({ action: 'list-size-rules' })).data as {
            revision: number
            rules: { id: string; version: number }[]
          }
          const rule = rules.rules.find((item) => item.id === createdRuleId)
          if (!rule) return
          await execute({
            action: 'remove-size-rule',
            values: {
              id: rule.id,
              version: rule.version,
              expectedRevision: rules.revision,
              confirmed: true,
            },
          })
        })
        await cleanup('restore model profile binding', async () => {
          const profiles = (await execute({ action: 'list-model-profiles' })).data as {
            revision: number
            profiles: { id: string; version: number }[]
          }
          await execute({
            action: 'bind-model-profile',
            storeId: store,
            values: { profileId: initialProfileBinding, revision: profiles.revision },
          })
          if (!profileId) return
          const profile = profiles.profiles.find((item) => item.id === profileId)
          if (!profile) return
          await execute({
            action: 'remove-model-profile',
            values: { id: profile.id, version: profile.version, confirmed: true },
          })
        })
        await cleanup('snapshot fixture counts', async () => {
          cleanupSnapshot = await snapshot()
        })
        await cleanup('size rule count', async () => {
          afterRuleCount = (
            (await execute({ action: 'list-size-rules' })).data as { rules: unknown[] }
          ).rules.length
        })
        await cleanup('model profile count', async () => {
          afterProfileCount = (
            (await execute({ action: 'list-model-profiles' })).data as { profiles: unknown[] }
          ).profiles.length
        })
      }
      if (cleanupFailures.length)
        throw new Error(`尺码视觉测试清理失败：${cleanupFailures.join('；')}`)
      if (primaryError) throw primaryError
      assert.ok(cleanupSnapshot)
      assert.equal(cleanupSnapshot.stores.length, baseline.stores.length)
      assert.equal(cleanupSnapshot.products.total, baseline.products.total)
      assert.equal(afterRuleCount, initialRules.rules.length)
      assert.equal(afterProfileCount, initialProfiles.profiles.length)
    })
    await check('business:work-order-persistence', '/shop/manage', async () => {
      const result = await execute({
        action: 'create-work-order',
        values: {
          storeId: storeA,
          type: '其他事项',
          orderNo: 'fixture-order',
          buyer: '合成顾客',
          priority: 'normal',
          description: '隔离测试',
        },
      })
      await execute({
        action: 'add-work-order-note',
        values: { id: result.data.id, text: '本机跟进记录' },
      })
      await execute({
        action: 'set-work-order-status',
        values: { id: result.data.id, status: 'working' },
      })
      assert.equal((await snapshot()).workOrders[0].notes[0].text, '本机跟进记录')
    })
    await check('business:restart-and-offline-draft', '/', async () => {
      // 质检文件按严格 schema 读取；合成行必须来自真实存在的店铺，
      // 否则空 storeId 会被判成“记录损坏”，掩盖真正的重启验证。
      const fixtureStore = (await snapshot()).stores.find((store) => store.id === storeA)
      assert.ok(fixtureStore, '重启夹具缺少 business:ui-add-store 建立的有效店铺')
      const storesFile = path.join(dataDir, 'stores.json')
      const stores = JSON.parse(fs.readFileSync(storesFile, 'utf8')) as {
        stores: { aiEnabled: boolean }[]
      }
      for (const row of stores.stores) row.aiEnabled = true
      fs.writeFileSync(storesFile, JSON.stringify(stores))
      fs.writeFileSync(
        path.join(dataDir, 'conversations.json'),
        JSON.stringify([
          {
            storeId: fixtureStore.id,
            uid: 'fixture-buyer',
            name: '合成顾客',
            status: 'pending',
            messages: [{ from: 'buyer', type: 'text', content: '原始测试问题', ts: 100000 }],
            updatedAt: 100000,
          },
        ]),
      )
      const recordId = randomUUID()
      fs.writeFileSync(
        path.join(dataDir, 'conversation-quality.json'),
        JSON.stringify({
          version: 1,
          rows: [
            {
              id: recordId,
              storeId: fixtureStore.id,
              uid: 'fixture-buyer',
              name: '合成顾客',
              storeName: fixtureStore.storeName,
              platform: fixtureStore.platform,
              status: 'pending',
              note: '',
              version: 1,
              updatedAt: 100000,
              reviewedAt: 0,
              events: [],
            },
          ],
        }),
      )
      await options.restart()
      const s = await snapshot()
      assert.notEqual(s.workspaceId, oldWorkspace)
      assert.equal(s.stores.length, 2)
      assert.ok(s.stores.every((row) => !row.aiEnabled))
      assert.equal(s.products.total, 2)
      assert.equal(s.welcomeByStore[storeA].enabled, true)
      assert.equal(s.workOrders[0].status, 'working')
      await assert.rejects(
        win.webContents.executeJavaScript(
          `window.yunduoDesktop.backendExecute(${JSON.stringify({ workspaceId: oldWorkspace, action: 'refresh', values: {} })})`,
        ),
      )
      await execute({
        action: 'select-conversation',
        storeId: storeA,
        conversationId: 'fixture-buyer',
      })
      await execute({
        action: 'save-auxiliary-draft',
        storeId: storeA,
        conversationId: 'fixture-buyer',
        values: { text: '发送失败后应保留的草稿' },
      })
      await assert.rejects(
        execute({
          action: 'send-reply',
          storeId: storeA,
          conversationId: 'fixture-buyer',
          values: { reply: '发送失败后应保留的草稿' },
        }),
      )
      assert.equal((await snapshot()).auxiliary.drafts[0].text, '发送失败后应保留的草稿')
      await execute({
        action: 'learn-conversation-correction',
        storeId: storeA,
        conversationId: 'fixture-buyer',
        values: {
          recordId,
          version: 1,
          question: '原始测试问题',
          messageTs: 100000,
          answer: '合成标准答案',
          confirmed: true,
        },
      })
      assert.ok(
        JSON.stringify((await execute({ action: 'list-intent-packs' })).data).includes(
          '合成标准答案',
        ),
      )
    })
    await check('business:buyer-message-ai-status', '/logs', async () => {
      const state = await snapshot()
      assert.ok(
        state.conversations.some(
          (row) =>
            row.storeId === storeA &&
            row.uid === 'fixture-buyer' &&
            row.messages.some((message) => message.ts === 100000),
        ),
      )
      assert.ok(
        !state.review.logs.some((log) => log.kind === '买家消息' && log.uid === 'fixture-buyer'),
        '重启前的历史消息不应进入本次实时日志',
      )
      await load('/logs')
      await win.webContents.executeJavaScript(
        `Array.from(document.querySelectorAll('[role="tab"]')).find(n=>n.textContent.includes('消息与运行日志')).click()`,
      )
      await wait(
        `Array.from(document.querySelectorAll('[role="tab"]')).some(n=>n.textContent.includes('消息与运行日志')&&n.getAttribute('aria-selected')==='true')&&Boolean(document.querySelector('[data-log-console]'))`,
      )
      await win.webContents.executeJavaScript(
        `new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))`,
      )
      const shot = await win.webContents.capturePage()
      fs.writeFileSync(
        path.resolve('.local/artifacts/desktop/message-ai-diagnostics.png'),
        shot.toPNG(),
      )
    })
    await check('business:untrusted-window-rejected', '/', async () => {
      const outsider = new BrowserWindow({
        show: false,
        webPreferences: {
          preload: path.join(__dirname, 'preload.cjs'),
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
        },
      })
      try {
        await outsider.loadURL('data:text/html,<h1>untrusted</h1>')
        assert.equal(
          await outsider.webContents.executeJavaScript(
            'window.yunduoDesktop.backendSnapshot().then(()=>false,()=>true)',
          ),
          true,
        )
        assert.equal(
          await outsider.webContents.executeJavaScript(
            'window.yunduoDesktop.copyGenericPhrase("unknown").then(()=>false,()=>true)',
          ),
          true,
        )
      } finally {
        outsider.destroy()
      }
    })
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}
